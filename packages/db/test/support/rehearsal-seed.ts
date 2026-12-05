// CI ONLY: synthetic data for the restore rehearsal (.github/workflows/operations.yml). It loads the test fixtures and a
// customer per business into the database named by DATABASE_MIGRATOR_URL. Never run against a real environment.
import pg from 'pg';
import { FIXTURE, loadFixtures } from './fixtures.js';

const url = process.env.DATABASE_MIGRATOR_URL;
if (!url) throw new Error('DATABASE_MIGRATOR_URL is required');
if (process.env.GITHUB_ACTIONS !== 'true')
  throw new Error('the rehearsal seed runs only in GitHub Actions, never on a machine holding records');

const db = new pg.Client({ connectionString: url });
await db.connect();
try {
  await loadFixtures(db);
  for (const [label, f] of Object.entries(FIXTURE)) {
    await db.query(
      `INSERT INTO customers.customers (merchant_id, branch_id, full_name, phone) VALUES ($1, $2, $3, $4)`,
      [f.merchantId, f.branchId, `Synthetic Customer ${label}`, '+2340000000001'],
    );
  }
  process.stdout.write('synthetic rehearsal data loaded\n');
} finally {
  await db.end();
}
