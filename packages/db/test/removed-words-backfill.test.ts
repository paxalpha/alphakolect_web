import { randomBytes, randomUUID } from 'node:crypto';
import { cpSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectionConfig } from './support/env.js';
import { createTestDatabase, dropTestDatabase, migrateDeploy, runPrisma } from './support/setup-db.js';

// A customer removed before 20261226130000 still has the words typed about them: the migration clears them. The same
// runs when an older backup is restored and upgraded.

const MIGRATION = '20261226130000_removed_customer_words';
const FIXED = "Removed with the customer's details";
const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const migrationsDir = path.join(packageDir, 'prisma/migrations');

let database: string | undefined;
let db: pg.Client;

/** `prisma migrate deploy` with only the migrations before this one, from a temporary directory. */
function deployEarlierMigrations(name: string) {
  const dir = mkdtempSync(path.join(tmpdir(), 'alphakolect-backfill-'));
  try {
    const subset = path.join(dir, 'migrations');
    const earlier = readdirSync(migrationsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name < MIGRATION)
      .map((d) => d.name);
    for (const entry of [...earlier, 'migration_lock.toml'])
      cpSync(path.join(migrationsDir, entry), path.join(subset, entry), { recursive: true });
    const config = path.join(dir, 'prisma.config.ts');
    writeFileSync(
      config,
      `export default {
  schema: ${JSON.stringify(path.join(packageDir, 'prisma/schema.prisma'))},
  migrations: { path: ${JSON.stringify(subset)} },
  datasource: { url: process.env.DATABASE_MIGRATOR_URL },
};\n`,
    );
    const { status, output } = runPrisma(['migrate', 'deploy', '--config', config], name);
    if (status !== 0)
      throw new Error(`migrate deploy to the start point failed (exit ${status}):\n${output}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A removed or active customer with typed words on a cancelled collection and on one application of each kind. */
async function customerWithWords(status: 'active' | 'anonymised') {
  const merchant = randomUUID();
  const customer = randomUUID();
  await db.query(
    `INSERT INTO customers.customers (id, merchant_id, branch_id, full_name, phone, status, anonymised_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    status === 'anonymised'
      ? [customer, merchant, randomUUID(), 'Removed customer', null, status, new Date()]
      : [customer, merchant, randomUUID(), 'Ada Obi', '+2348030000000', status, null],
  );
  await db.query(
    `INSERT INTO savings.collections (merchant_id, customer_id, agent_membership_id, package_id, amount_minor,
       collected_on, status, idem_key, recorded_entry_id, cancelled_at, cancel_reason, cancel_entry_id)
     VALUES ($1, $2, $3, $4, 100, current_date, 'cancelled', $5, $6, now(), 'Ada said so', $7)`,
    [
      merchant,
      customer,
      randomUUID(),
      randomUUID(),
      randomBytes(8).toString('hex'),
      randomUUID(),
      randomUUID(),
    ],
  );
  const application = (table: string, columns: string, values: string) =>
    db.query(
      `INSERT INTO ${table} (merchant_id, customer_id, product_id, product_name, ${columns}, principal_minor,
         interest_minor, total_minor, purpose, status, submitted_by_membership_id, decided_at, decision_reason,
         idem_key)
       VALUES ($1, $2, $3, 'Plan', ${values}, 100, 0, 100, 'School fees for Ada', 'cancelled', $4, now(),
         'Ada withdrew', $5)`,
      [merchant, customer, randomUUID(), randomUUID(), randomBytes(8).toString('hex')],
    );
  await application(
    'loans.applications',
    'interest_rate_bp, frequency, installments, charge_minor',
    "0, 'weekly', 4, 0",
  );
  await application('investments.applications', 'rate_bp, term_days', '0, 30');
  return customer;
}

const words = async (customer: string) =>
  (
    await db.query(
      `SELECT x.cancel_reason, l.purpose AS loan_purpose, l.decision_reason AS loan_reason,
              i.purpose AS investment_purpose, i.decision_reason AS investment_reason
         FROM savings.collections x
         JOIN loans.applications l ON l.customer_id = x.customer_id
         JOIN investments.applications i ON i.customer_id = x.customer_id
        WHERE x.customer_id = $1`,
      [customer],
    )
  ).rows;

beforeAll(async () => {
  database = await createTestDatabase();
  deployEarlierMigrations(database);
  db = new pg.Client(connectionConfig('superuser', database));
  await db.connect();
});

afterAll(async () => {
  await db?.end();
  if (database) await dropTestDatabase(database);
});

describe('the words typed about a customer removed before the migration', () => {
  it('are cleared by it, and an active customer’s are kept', async () => {
    // Only the rows the migration reads are written; their parents are left out (no foreign keys, this session only).
    await db.query(`SET session_replication_role = replica`);
    const removed = await customerWithWords('anonymised');
    const active = await customerWithWords('active');
    await db.query(`SET session_replication_role = origin`);

    migrateDeploy(database!);

    expect(await words(removed)).toEqual([
      {
        cancel_reason: FIXED,
        loan_purpose: null,
        loan_reason: FIXED,
        investment_purpose: null,
        investment_reason: FIXED,
      },
    ]);
    expect(await words(active)).toEqual([
      {
        cancel_reason: 'Ada said so',
        loan_purpose: 'School fees for Ada',
        loan_reason: 'Ada withdrew',
        investment_purpose: 'School fees for Ada',
        investment_reason: 'Ada withdrew',
      },
    ]);
  });
});
