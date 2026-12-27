import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectAs } from './support/db.js';

// Every column of a customer's record that can hold typed words is listed here with what a removal of their details
// does to it. A new one fails this test until both removal functions (the last definition of each) deal with it and
// apps/api/test/customers/removed-words.test.ts writes to it.

const DEALT_WITH = [
  // A system code, never typed.
  'identity.sessions.revoke_reason',
  'investments.applications.decision_reason',
  'investments.applications.purpose',
  'loans.applications.decision_reason',
  'loans.applications.purpose',
  'loans.loans.cancel_reason',
  'loans.loans.default_correction_reason',
  'loans.loans.default_reason',
  'savings.collections.cancel_reason',
  'savings.opening_balances.reason',
  'savings.opening_balances.reversal_reason',
  'tenancy.confirmation_requests.reason',
];
const REMOVALS = ['customers.anonymise_customer', 'customers.repeat_anonymisation'];

let owner: pg.Client;
beforeAll(async () => {
  owner = await connectAs('superuser');
});
afterAll(async () => {
  await owner.end();
});

describe('typed words on a customer’s records', () => {
  it('are in no column that a removal of the customer’s details does not know', async () => {
    const { rows } = await owner.query<{ column: string }>(
      `SELECT c.table_schema || '.' || c.table_name || '.' || c.column_name AS column
         FROM information_schema.columns c
        WHERE c.data_type = 'text'
          AND c.column_name ~ '(reason|note|purpose|narrative|comment|description|message)'
          AND EXISTS (SELECT 1 FROM information_schema.columns k
                       WHERE k.table_schema = c.table_schema AND k.table_name = c.table_name
                         AND k.column_name IN ('customer_id', 'about_customer_id'))
        ORDER BY 1`,
    );
    expect(rows.map((r) => r.column)).toEqual(DEALT_WITH);
  });

  it.each(REMOVALS)('%s clears every one of them', async (name) => {
    const { rows } = await owner.query<{ body: string }>(
      `SELECT p.prosrc AS body FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname || '.' || p.proname = $1`,
      [name],
    );
    for (const column of DEALT_WITH.slice(1)) {
      const [schema, table, field] = column.split('.') as [string, string, string];
      expect(rows[0]!.body, `${name} and ${column}`).toMatch(
        new RegExp(`UPDATE ${schema}\\.${table} \\w+\\s+SET [^;]*\\b${field} =`),
      );
    }
  });
});
