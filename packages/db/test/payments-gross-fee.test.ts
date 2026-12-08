import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectSqlState, SQLSTATE } from './support/db.js';
import { connectionConfig, createTestDatabase, dropTestDatabase } from './support/setup-db.js';

// P9 Option B (docs/architecture/P9_FEE_CORRECTION_PLAN.md; CROSS_PHASE_DECISIONS.md §19.1). In a database of its own,
// built migration by migration: money is recorded as it was before the gross and the fee were kept, the migration is
// applied over it, and then the new rules are tried. The platform's wallet is used, so no business has to be signed up.

const MIGRATION = '20261130000100_payments_gross_and_fee';
const migrations = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../prisma/migrations');
const names = readdirSync(migrations, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .sort();

const ACCOUNT = '9000000001';
let database: string;
let owner: pg.Client;

const apply = async (wanted: (name: string) => boolean) => {
  for (const name of names.filter(wanted))
    await owner.query(readFileSync(path.join(migrations, name, 'migration.sql'), 'utf8'));
};
const rows = async (sql: string, params: unknown[] = []) => (await owner.query(sql, params)).rows;
const one = async (sql: string, params: unknown[] = []) => (await rows(sql, params))[0];
const storeEvent = async (reference: string) =>
  (await one(`SELECT payments.store_event('fake', '{}', '{}', $1) AS id`, [reference])).id as string;
const claim = async (eventId: string) =>
  (
    await one(
      `UPDATE payments.provider_events SET lease_token = gen_random_uuid(), attempts = attempts + 1
        WHERE id = $1 RETURNING lease_token`,
      [eventId],
    )
  ).lease_token as string;

type Answer = {
  tx: string;
  gross: number | string | null;
  fee: number | string | null;
  credit: number | string | null;
};
const record = async (eventId: string, token: string, a: Answer) =>
  (
    await one(
      `SELECT payments.record_event($1, $2, true, $3, $4, $5::bigint, $6::bigint, $7::bigint, 'NGN', 'successful',
                                    now(), 5) AS o`,
      [eventId, token, a.tx, ACCOUNT, a.gross, a.fee, a.credit],
    )
  ).o as string;
const refuse = async (eventId: string, token: string, reason: string) =>
  (await one(`SELECT payments.refuse_event($1, $2, $3) AS o`, [eventId, token, reason])).o as string;
/** As the worker does it: one claim; an answer the books refuse is then refused under that claim. */
const confirm = async (eventId: string, a: Answer) => {
  const token = await claim(eventId);
  const outcome = await record(eventId, token, a);
  if (outcome.startsWith('invalid:'))
    expect(await refuse(eventId, token, outcome.slice('invalid:'.length))).toBe('refused');
  return outcome;
};

/** Everything the books hold, as it stands: what must not move unless money is credited. */
const books = async () => ({
  entries: await rows(`SELECT to_jsonb(e) AS row FROM ledger.journal_entries e ORDER BY e.id`),
  lines: await rows(`SELECT to_jsonb(l) AS row FROM ledger.journal_lines l ORDER BY to_jsonb(l)::text`),
  balances: await rows(`SELECT to_jsonb(p) AS row FROM ledger.balance_projection p ORDER BY p.account_id`),
});
const transaction = (tx: string) =>
  one(
    `SELECT amount_minor::text AS amount, gross_amount_minor::text AS gross, provider_fee_minor::text AS fee, matched
       FROM payments.provider_transactions WHERE provider_tx_id = $1`,
    [tx],
  );
const openFindings = (reference: string) =>
  rows(
    `SELECT reason, provider_event_id FROM payments.reconciliation_findings
      WHERE scope = 'event' AND status = 'open' AND event_key = 'fake:' || $1`,
    [reference],
  );
const id = () => `tx-${randomBytes(8).toString('hex')}`;

const OLD = 'legacy-tx';
let before: Awaited<ReturnType<typeof books>>;
let after: Awaited<ReturnType<typeof books>>;

beforeAll(async () => {
  database = await createTestDatabase();
  owner = new pg.Client(connectionConfig('migrator', database));
  await owner.connect();
  await apply((name) => name < MIGRATION);
  await owner.query(
    `INSERT INTO payments.live_wallets
       (owner_kind, provider, alias, status, provider_ref, account_number, account_name, bank_name, activated_at)
     VALUES ('platform', 'fake', 'AKP-legacy', 'active', 'ref-1', $1, 'AlphaKolect', 'Fake Bank', now())`,
    [ACCOUNT],
  );
  const event = await storeEvent(OLD);
  const credited = await one(
    `SELECT payments.record_event($1, $2, true, $3, $4, 5000, 'NGN', 'successful', now(), 5) AS o`,
    [event, await claim(event), OLD, ACCOUNT],
  );
  expect(credited.o).toBe('credited');
  await owner.query(`SELECT payments.record_finding('event', NULL, 1, 0)`);
  before = await books();
  await apply((name) => name >= MIGRATION);
  after = await books();
}, 120_000);

afterAll(async () => {
  await owner?.end();
  if (database) await dropTestDatabase(database);
});

describe('the migration over money already recorded', () => {
  it('touches no ledger entry, line or balance', () => {
    expect(before.entries.length).toBeGreaterThan(0);
    expect(after).toEqual(before);
  });

  it('leaves the split of an older row unknown, and its amount as it was: nothing is derived', async () => {
    expect(await transaction(OLD)).toEqual({ amount: '5000', gross: null, fee: null, matched: 'credited' });
  });

  it('keeps the old shared event finding, which names no event', async () => {
    expect(
      await one(
        `SELECT count(*)::int AS n FROM payments.reconciliation_findings
          WHERE scope = 'event' AND provider_event_id IS NULL AND status = 'open'`,
      ),
    ).toEqual({ n: 1 });
  });

  it('the same money confirmed again is a duplicate, and the older row is not filled in', async () => {
    expect(await confirm(await storeEvent(OLD), { tx: OLD, gross: 5100, fee: 100, credit: 5000 })).toBe(
      'duplicate',
    );
    expect(await transaction(OLD)).toMatchObject({ gross: null, fee: null, matched: 'credited' });
    expect(await books()).toEqual(before);
  });

  it.each([
    ['a gross with no fee', 'gross_amount_minor = 10'],
    ['a fee with no gross', 'provider_fee_minor = 1'],
    ['a fee above the gross', 'gross_amount_minor = 10, provider_fee_minor = 11'],
    ['a negative fee', 'gross_amount_minor = 10, provider_fee_minor = -1'],
    ['a gross of nothing', 'gross_amount_minor = 0, provider_fee_minor = 0'],
    ['a gross above the ceiling', 'gross_amount_minor = 10000000000001, provider_fee_minor = 1'],
  ])('the table refuses %s', async (_name, set) => {
    await expectSqlState(
      owner.query(`UPDATE payments.provider_transactions SET ${set} WHERE provider_tx_id = '${OLD}'`),
      SQLSTATE.checkViolation,
    );
  });
});

describe('recording a deposit with its gross and fee', () => {
  it('keeps both beside the credit, and the books receive the credit', async () => {
    const tx = id();
    expect(await confirm(await storeEvent(tx), { tx, gross: 1000, fee: 10, credit: 990 })).toBe('credited');
    expect(await transaction(tx)).toEqual({ amount: '990', gross: '1000', fee: '10', matched: 'credited' });
    expect(
      await one(
        `SELECT sum(l.amount_minor)::text AS moved FROM ledger.journal_lines l
           JOIN payments.provider_transactions t ON t.entry_id = l.entry_id
          WHERE t.provider_tx_id = $1 AND l.side = 'debit'`,
        [tx],
      ),
    ).toEqual({ moved: '990' });
  });

  it.each([
    ['no gross', { gross: null, fee: 10, credit: 990 }, 'gross_invalid'],
    ['a gross of nothing', { gross: 0, fee: 0, credit: 0 }, 'gross_invalid'],
    ['a gross above the ceiling', { gross: '10000000000001', fee: 1, credit: 1 }, 'gross_invalid'],
    ['no fee', { gross: 1000, fee: null, credit: 1000 }, 'fee_absent'],
    ['a negative fee', { gross: 1000, fee: -1, credit: 1001 }, 'fee_invalid'],
    ['a fee above the gross', { gross: 1000, fee: 1001, credit: 1 }, 'fee_above_gross'],
    ['a credit of nothing', { gross: 1000, fee: 1000, credit: 0 }, 'net_below_one'],
    ['no credit', { gross: 1000, fee: 10, credit: null }, 'net_below_one'],
    ['a credit above the ceiling', { gross: 1000, fee: 10, credit: '10000000000001' }, 'net_above_ceiling'],
  ])(
    'with %s credits nothing, raises nothing, and tells the platform team once',
    async (_name, answer, reason) => {
      const tx = id();
      const stood = await books();
      const event = await storeEvent(tx);
      expect(await confirm(event, { tx, ...answer })).toBe(`invalid:${reason}`);
      expect(await confirm(event, { tx, ...answer })).toBe(`invalid:${reason}`);
      // The same notification delivered again is another stored row of the same payment.
      expect(await confirm(await storeEvent(tx), { tx, ...answer })).toBe(`invalid:${reason}`);
      expect(await openFindings(tx)).toEqual([{ reason, provider_event_id: event }]);
      expect(await transaction(tx)).toBeUndefined();
      expect(await books()).toEqual(stood);
      expect(
        await one(
          `SELECT status, lease_token, next_check_at > now() AS later FROM payments.provider_events WHERE id = $1`,
          [event],
        ),
      ).toEqual({ status: 'pending', lease_token: null, later: true });
    },
  );

  it('a later usable answer credits once, however often the payment is confirmed', async () => {
    const tx = id();
    const event = await storeEvent(tx);
    expect(await confirm(event, { tx, gross: 1000, fee: null, credit: 1000 })).toBe('invalid:fee_absent');
    expect(await confirm(event, { tx, gross: 1000, fee: 10, credit: 990 })).toBe('credited');
    expect(await confirm(await storeEvent(tx), { tx, gross: 1000, fee: 10, credit: 990 })).toBe('duplicate');
    expect(
      await one(
        `SELECT count(*)::int AS n FROM ledger.journal_entries e
           JOIN payments.provider_transactions t ON t.entry_id = e.id WHERE t.provider_tx_id = $1`,
        [tx],
      ),
    ).toEqual({ n: 1 });
    expect(await openFindings(tx)).toHaveLength(1);
  });

  it('another fee for the same credit is a contradiction: for a person, and nothing more is posted', async () => {
    const tx = id();
    expect(await confirm(await storeEvent(tx), { tx, gross: 1000, fee: 10, credit: 990 })).toBe('credited');
    const stood = await books();
    expect(await confirm(await storeEvent(tx), { tx, gross: 1010, fee: 20, credit: 990 })).toBe('review');
    expect(await books()).toEqual(stood);
  });

  it('refusing answers only to the claim that holds the event: an older one opens nothing', async () => {
    const tx = id();
    const event = await storeEvent(tx);
    const older = await claim(event);
    await claim(event);
    expect(await refuse(event, older, 'fee_absent')).toBe('stale');
    expect(await openFindings(tx)).toEqual([]);
  });

  it('two events with unusable answers have a finding each, each naming its own', async () => {
    const [a, b] = [id(), id()];
    await confirm(await storeEvent(a), { tx: a, gross: 1000, fee: null, credit: 1000 });
    await confirm(await storeEvent(b), { tx: b, gross: 1000, fee: null, credit: 1000 });
    expect(await openFindings(a)).toHaveLength(1);
    expect(await openFindings(b)).toHaveLength(1);
  });
});
