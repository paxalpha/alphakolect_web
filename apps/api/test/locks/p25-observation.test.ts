import { loadCatalog } from '@alphakolect/db/lock-analysis';
import pg from 'pg';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';

// TEMPORARY, for the diagnosis of P-25 only; removed before the fix is offered for review. It reads the catalogue of
// the shared run database over and over while the other API test files run in their own workers, and fails with the
// name of every function whose definition could not be read: which functions disappear under the analysis, in this
// suite, in GitHub Actions.
const SCHEMAS = ['identity', 'tenancy', 'audit', 'util', 'ledger', 'customers'];
const WATCH_MS = 90_000;
const owner = new pg.Client({ connectionString: inject('ownerDatabaseUrl') });

beforeAll(() => owner.connect());
afterAll(() => owner.end());

it(
  'P-25 observation: every read of the shared catalogue while the suite runs',
  { timeout: 150_000 },
  async () => {
    const unreadable: string[] = [];
    let reads = 0;
    const until = Date.now() + WATCH_MS;
    while (Date.now() < until) {
      try {
        await loadCatalog(owner, SCHEMAS);
      } catch (err) {
        unreadable.push((err as Error).message);
      }
      reads += 1;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    process.stdout.write(`P-25 observation: ${reads} reads, ${unreadable.length} unreadable
`);
    expect(unreadable).toEqual([]);
  },
);
