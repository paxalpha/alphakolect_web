import { createHash, randomBytes } from 'node:crypto';
import { cpSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectSqlState, inTenantTx, SQLSTATE } from './support/db.js';
import { connectionConfig } from './support/env.js';
import { issuingShippedOff, runEveryTask } from './support/scheduled-tasks.js';
import { createTestDatabase, dropTestDatabase, migrateDeploy, runPrisma } from './support/setup-db.js';

// The upgrade path. migrations.test.ts proves the migrations from zero; a database that already holds records takes
// only the newer ones. Here a database is built at an earlier point, filled with synthetic data through the functions
// the API calls, and then given every remaining migration. The data, the grants and the rules must survive.

/**
 * The first migration that is NOT in the starting database: everything before it is what `main` held on 9 December
 * 2026. Every migration from this one on, including ones added later, is applied to the filled database. To move the
 * start point forward (after a release), name a later migration.
 */
const FIRST_NEW_MIGRATION = '20261216000100_platform_grant_editor';

/** Reference tables a migration may add to or re-word; every row they held before must still be there. */
const REFERENCE_TABLES = [
  'audit.event_catalog',
  'identity.permission_catalog',
  'ledger.chart_template',
  'ledger.posting_templates',
];

/** The chart gained accounts, so each existing ledger gained rows here; checked by name below. */
const GROWN_TABLES = ['ledger.accounts', 'ledger.balance_projection'];
const NEW_ACCOUNTS = ['2310', '3200', '5400'];

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const migrationsDir = path.join(packageDir, 'prisma/migrations');
const allMigrations = readdirSync(migrationsDir, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .sort();
const oldMigrations = allMigrations.filter((name) => name < FIRST_NEW_MIGRATION);

let database: string | undefined;
let app: pg.Client;
let owner: pg.Client;

const hash = () => createHash('sha256').update(randomBytes(32)).digest('hex');
const ARGON = `$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ$x`;
const email = (tag: string) => `${tag}-${randomBytes(5).toString('hex')}@example.test`;
const one = async (sql: string, params: unknown[] = []) => (await owner.query(sql, params)).rows[0];
const call = async (sql: string, params: unknown[]) => (await app.query(sql, params)).rows[0];

/** `prisma migrate deploy` with only the migrations before the start point, from a temporary directory. */
function deployOldMigrations(name: string, before = FIRST_NEW_MIGRATION) {
  const dir = mkdtempSync(path.join(tmpdir(), 'alphakolect-upgrade-'));
  try {
    const subset = path.join(dir, 'migrations');
    const earlier = before === FIRST_NEW_MIGRATION ? oldMigrations : allMigrations.filter((m) => m < before);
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

const appliedMigrations = async () =>
  (
    await owner.query(
      `SELECT migration_name FROM public._prisma_migrations
        WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name`,
    )
  ).rows.map((r) => r.migration_name as string);

// ── synthetic data, through the functions the API calls ──

async function secondFactor(identityId: string) {
  await owner.query(
    `INSERT INTO identity.totp_credentials (identity_id, secret_ciphertext, secret_key_id, confirmed_at)
     VALUES ($1, decode(repeat('00', 48), 'hex'), 'test-fixture', now())`,
    [identityId],
  );
}

async function session(identityId: string, audience: string, membershipId: string) {
  const [idle, absolute] = audience === 'platform' ? [3600, 43200] : [86400, 1209600];
  const row = await call(
    `SELECT * FROM identity.create_session($1, $2, $3, 'full', $4, $5, $6, NULL, NULL)`,
    [identityId, audience, membershipId, hash(), idle, absolute],
  );
  return row.session_id as string;
}

async function person(tag: string) {
  return (
    await one(
      `INSERT INTO identity.identities (email, email_verified_at, password_hash) VALUES ($1, now(), $2) RETURNING id`,
      [email(tag), ARGON],
    )
  ).id as string;
}

/**
 * One business: its owner, a staff member on a role with permissions, an agent, a customer of the agent enrolled on a
 * package, one approved collection (with its remittance and journal) and one collection still awaiting approval.
 */
async function business(label: string) {
  const signup = await call(`SELECT * FROM identity.signup_merchant_owner($1, $2, $3)`, [
    email('owner'),
    ARGON,
    `Upgrade ${label}`,
  ]);
  const verification = hash();
  await app.query(`SELECT identity.issue_one_time_token($1, 'email_verification', $2, 3600, NULL)`, [
    signup.identity_id,
    verification,
  ]);
  await app.query(`SELECT identity.verify_email($1)`, [verification]);
  const merchantId = signup.merchant_id as string;
  const ownerMembership = (
    await one(`SELECT id FROM tenancy.merchant_memberships WHERE identity_id = $1`, [signup.identity_id])
  ).id as string;
  await secondFactor(signup.identity_id);
  const ownerSession = await session(signup.identity_id, 'merchant', ownerMembership);
  const branchId = (
    await one(`INSERT INTO tenancy.branches (merchant_id, name) VALUES ($1, $2) RETURNING id`, [
      merchantId,
      `Branch ${label}`,
    ])
  ).id as string;

  const roleId = (
    await one(`INSERT INTO tenancy.roles (merchant_id, name) VALUES ($1, 'Teller') RETURNING id`, [
      merchantId,
    ])
  ).id as string;
  const role = await call(`SELECT outcome FROM tenancy.set_role_permissions($1, $2, $3)`, [
    ownerSession,
    roleId,
    ['merchant.savings.read', 'merchant.packages.manage'],
  ]);
  expect(role.outcome).toBe('ok');

  const join = async (kind: 'staff' | 'agent', role: string | null) => {
    const identityId = await person(kind);
    const membershipId = (
      await one(
        `INSERT INTO tenancy.merchant_memberships (merchant_id, identity_id, kind, role_id)
         VALUES ($1, $2, $3, $4) RETURNING id`,
        [merchantId, identityId, kind, role],
      )
    ).id as string;
    return { identityId, membershipId };
  };
  const staff = await join('staff', roleId);
  const agent = await join('agent', null);
  await secondFactor(staff.identityId);
  const staffSession = await session(staff.identityId, 'merchant', staff.membershipId);
  const agentSession = await session(agent.identityId, 'agent', agent.membershipId);

  const pkg = await call(
    `SELECT * FROM savings.create_package($1, $2, 'fixed', 100000, 'first_contribution', NULL, NULL, NULL, NULL)`,
    [ownerSession, `Daily ${label}`],
  );
  expect(pkg.outcome).toBe('ok');
  const customer = await call(
    `SELECT * FROM customers.create_customer($1, $2, 'Ada Obi', '08030000001', NULL, NULL, NULL, $3)`,
    [ownerSession, branchId, agent.membershipId],
  );
  expect(customer.outcome).toBe('ok');
  const enrolled = await call(`SELECT * FROM savings.enrol_customer($1, $2, $3)`, [
    ownerSession,
    customer.id,
    pkg.id,
  ]);
  expect(enrolled.outcome).toBe('ok');

  const collect = async (amount: number) => {
    const row = await call(`SELECT * FROM savings.record_collection($1, $2, $3, $4)`, [
      agentSession,
      customer.id,
      amount,
      `k-${randomBytes(8).toString('hex')}`,
    ]);
    expect(row.outcome).toBe('ok');
    return row.id as string;
  };
  const approved = await collect(500_000);
  const remittance = await call(`SELECT * FROM savings.approve_remittance($1, $2, $3, $4)`, [
    ownerSession,
    agent.membershipId,
    [approved],
    500_000,
  ]);
  expect(remittance.outcome).toBe('ok');
  const pending = await collect(200_000);

  return {
    merchantId,
    ownerSession,
    staffSession,
    agentMembershipId: agent.membershipId,
    packageId: pkg.id as string,
    customerId: customer.id as string,
    approved,
    pending,
  };
}
type Business = Awaited<ReturnType<typeof business>>;

/** A super admin, and a support member it gives platform permissions. */
async function platformStaff() {
  const join = async (role: 'super_admin' | 'support') => {
    const identityId = await person(role);
    const membershipId = (
      await one(
        `INSERT INTO identity.platform_memberships (identity_id, role) VALUES ($1, $2) RETURNING id`,
        [identityId, role],
      )
    ).id as string;
    await secondFactor(identityId);
    return { membershipId, session: await session(identityId, 'platform', membershipId) };
  };
  const admin = await join('super_admin');
  const support = await join('support');
  const granted = await call(`SELECT * FROM identity.set_platform_grants($1, $2, $3, NULL, NULL, NULL)`, [
    admin.session,
    support.membershipId,
    ['platform.audit.read', 'platform.merchants.read'],
  ]);
  expect(granted.outcome).toBe('ok');
  return support;
}

// ── what must be the same afterwards ──

type TableState = { columns: string[]; key: string[]; rows: string[] };

/** Every row of every table, limited to the columns named, so that a column added later does not count. */
async function readRows(table: string, columns: string[]) {
  const list = columns.map((c) => `"${c}"`).join(', ');
  const { rows } = await owner.query(
    `SELECT to_jsonb(t)::text AS r FROM (SELECT ${list} FROM ${table}) t ORDER BY 1`,
  );
  return rows.map((r) => r.r as string);
}

async function snapshot() {
  const { rows: tables } = await owner.query(
    `SELECT n.nspname || '.' || c.relname AS name,
            ARRAY(SELECT a.attname::text FROM pg_attribute a
                   WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum) AS columns,
            ARRAY(SELECT a.attname::text FROM pg_index i
                    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = ANY (i.indkey)
                   WHERE i.indrelid = c.oid AND i.indisprimary ORDER BY a.attnum) AS key
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind IN ('r', 'p') AND n.nspname NOT IN ('public', 'pg_catalog', 'information_schema')
        AND n.nspname NOT LIKE 'pg\\_%'
      ORDER BY 1`,
  );
  const state = new Map<string, TableState>();
  for (const t of tables) {
    const columns = (REFERENCE_TABLES.includes(t.name) ? t.key : t.columns) as string[];
    state.set(t.name, { columns, key: t.key, rows: await readRows(t.name, columns) });
  }
  return state;
}

/** Each account's kept balance beside what its journal lines add up to. */
const ledgerBalances = async () =>
  (
    await owner.query(
      `SELECT a.merchant_id::text AS merchant, a.code, a.id::text AS account,
              p.balance_minor::text AS kept,
              COALESCE(SUM(CASE WHEN l.side = CASE WHEN a.type IN ('asset', 'expense') THEN 'debit' ELSE 'credit' END
                                THEN l.amount_minor ELSE -l.amount_minor END), 0)::text AS from_lines
         FROM ledger.accounts a
         JOIN ledger.balance_projection p ON p.account_id = a.id
         LEFT JOIN ledger.journal_lines l ON l.account_id = a.id
        GROUP BY a.merchant_id, a.code, a.id, p.balance_minor
        ORDER BY 1, 2, 3`,
    )
  ).rows;

const authority = async (sessionId: string) =>
  (await one(`SELECT permissions FROM identity.session_authority($1)`, [sessionId]))?.permissions ?? null;

let a: Business;
let b: Business;
let support: Awaited<ReturnType<typeof platformStaff>>;
let before: {
  applied: string[];
  tables: Map<string, TableState>;
  balances: unknown[];
  authority: unknown[];
};

const authorities = async () => [
  await authority(a.staffSession),
  await authority(b.staffSession),
  await authority(support.session),
];

beforeAll(async () => {
  database = await createTestDatabase();
  deployOldMigrations(database);
  app = new pg.Client(connectionConfig('app', database));
  owner = new pg.Client(connectionConfig('migrator', database));
  await Promise.all([app.connect(), owner.connect()]);

  a = await business('A');
  b = await business('B');
  support = await platformStaff();
  before = {
    applied: await appliedMigrations(),
    tables: await snapshot(),
    balances: await ledgerBalances(),
    authority: await authorities(),
  };

  migrateDeploy(database);
}, 300_000);

afterAll(async () => {
  await Promise.all([app?.end(), owner?.end()]);
  if (database) await dropTestDatabase(database);
});

describe(`a filled database takes the migrations from ${FIRST_NEW_MIGRATION} on`, () => {
  it('started before them and now has every one', async () => {
    expect(allMigrations).toContain(FIRST_NEW_MIGRATION);
    expect(before.applied).toEqual(oldMigrations);
    expect(await appliedMigrations()).toEqual(allMigrations);
  });

  it('was not empty: two businesses with journals and grants', () => {
    for (const table of [
      'tenancy.merchants',
      'tenancy.role_permissions',
      'identity.platform_membership_grants',
      'customers.customers',
      'savings.collections',
      'savings.remittances',
      'ledger.journal_entries',
      'ledger.journal_lines',
    ])
      expect(before.tables.get(table)!.rows.length, table).toBeGreaterThanOrEqual(2);
  });

  it('keeps every row, in every table it had', async () => {
    for (const [table, was] of before.tables) {
      const now = await readRows(table, was.columns);
      if (REFERENCE_TABLES.includes(table) || GROWN_TABLES.includes(table))
        expect(now, table).toEqual(expect.arrayContaining(was.rows));
      else expect(now, table).toEqual(was.rows);
    }
  });

  it('gives each business that existed the chart’s new accounts, empty, and nothing else', async () => {
    const { rows } = await owner.query(
      `SELECT a.merchant_id::text AS merchant, a.code, a.is_system, p.balance_minor::text AS balance
         FROM ledger.accounts a JOIN ledger.balance_projection p ON p.account_id = a.id
        WHERE a.code = ANY ($1) ORDER BY 1, 2`,
      [NEW_ACCOUNTS],
    );
    expect(rows).toEqual(
      [a.merchantId, b.merchantId]
        .sort()
        .flatMap((merchant) =>
          NEW_ACCOUNTS.map((code) => ({ merchant, code, is_system: true, balance: '0' })),
        ),
    );
    for (const table of GROWN_TABLES) {
      const was = before.tables.get(table)!;
      expect(await readRows(table, was.columns), table).toHaveLength(was.rows.length + rows.length);
    }
  });

  it('keeps every ledger balance, each still the sum of its journal lines', async () => {
    const now = await ledgerBalances();
    expect(now.filter((r) => !NEW_ACCOUNTS.includes(r.code))).toEqual(before.balances);
    for (const row of now) expect(row.from_lines, `${row.merchant} ${row.code}`).toBe(row.kept);
    expect(now.filter((r) => r.kept !== '0').length).toBeGreaterThan(0);
  });

  it('keeps what each existing grant allows', async () => {
    expect(await authorities()).toEqual(before.authority);
    expect(before.authority).toEqual([
      ['merchant.packages.manage', 'merchant.savings.read'],
      ['merchant.packages.manage', 'merchant.savings.read'],
      ['platform.audit.read', 'platform.merchants.read'],
    ]);
  });

  it('runs every scheduled task it ships on, and none it ships off', async () => {
    const { off } = await runEveryTask(owner);
    expect(off).toEqual(['billing.restrict_overdue', 'support.purge_closed']);
    await issuingShippedOff(owner);
  });

  it('matches schema.prisma exactly (no drift)', () => {
    const { status, output } = runPrisma(
      ['migrate', 'diff', '--from-config-datasource', '--to-schema', 'prisma/schema.prisma', '--exit-code'],
      database!,
    );
    expect(status, output).toBe(0);
  }, 120_000);

  it('still refuses one business the other’s records', async () => {
    for (const [mine, theirs] of [
      [a, b],
      [b, a],
    ] as const) {
      const listed = (
        await app.query(`SELECT id FROM savings.list_collections($1)`, [mine.ownerSession])
      ).rows.map((r) => r.id);
      expect(listed.sort()).toEqual([mine.approved, mine.pending].sort());
      expect(
        (
          await app.query(`SELECT id FROM savings.list_collections($1, $2)`, [
            mine.ownerSession,
            theirs.customerId,
          ])
        ).rows,
      ).toEqual([]);
      const approve = await call(`SELECT * FROM savings.approve_remittance($1, $2, $3, $4)`, [
        mine.ownerSession,
        theirs.agentMembershipId,
        [theirs.pending],
        200_000,
      ]);
      expect(approve.outcome).not.toBe('ok');
      const enrol = await call(`SELECT * FROM savings.enrol_customer($1, $2, $3)`, [
        mine.ownerSession,
        theirs.customerId,
        mine.packageId,
      ]);
      expect(enrol.outcome).toBe('not_found');
      await inTenantTx(app, mine.merchantId, async (db) => {
        const { rows } = await db.query(
          `SELECT DISTINCT merchant_id::text AS m FROM tenancy.merchant_memberships`,
        );
        expect(rows.map((r) => r.m)).toEqual([mine.merchantId]);
      });
      await inTenantTx(app, mine.merchantId, (db) =>
        expectSqlState(db.query(`SELECT 1 FROM savings.collections`), SQLSTATE.insufficientPrivilege),
      );
    }
    for (const x of [a, b])
      expect((await one(`SELECT status FROM savings.collections WHERE id = $1`, [x.pending])).status).toBe(
        'recorded',
      );
  });

  // Last: it writes.
  it('a collection recorded before the upgrade is approved after it, once', async () => {
    const approve = () =>
      call(`SELECT * FROM savings.approve_remittance($1, $2, $3, $4)`, [
        a.ownerSession,
        a.agentMembershipId,
        [a.pending],
        200_000,
      ]);
    expect((await approve()).outcome).toBe('ok');
    expect((await approve()).outcome).not.toBe('ok');
    for (const row of await ledgerBalances())
      expect(row.from_lines, `${row.merchant} ${row.code}`).toBe(row.kept);
  });
});

describe('the upgrade and a business that already used a new chart code', () => {
  // packages/db/README.md, "An upgrade stops: an account code is already in use", rehearsed: the upgrade stops and
  // renumbers nothing; the operator gives the business's accounts other codes, marks the stopped migration rolled
  // back and deploys again.
  it('stops on its own 2310 and 5400, and goes on once they have other codes, their money where it was', async () => {
    const stopped = '20261224040100_ledger_loan_investment_chart';
    const name = await createTestDatabase();
    const db = new pg.Client(connectionConfig('migrator', name));
    try {
      deployOldMigrations(name);
      await db.connect();
      const merchant = (
        await db.query(`SELECT merchant_id FROM identity.signup_merchant_owner($1, $2, $3)`, [
          email('owner'),
          ARGON,
          'Upgrade C',
        ])
      ).rows[0].merchant_id as string;
      const own = async (code: string, title: string, type: string) =>
        (
          await db.query(
            `WITH added AS (
               INSERT INTO ledger.accounts (merchant_id, ledger_id, code, name, type)
               SELECT merchant_id, id, $2, $3, $4 FROM ledger.ledgers WHERE merchant_id = $1
               RETURNING id, merchant_id)
             INSERT INTO ledger.balance_projection (account_id, merchant_id) SELECT id, merchant_id FROM added
             RETURNING account_id`,
            [merchant, code, title, type],
          )
        ).rows[0].account_id as string;
      const deposits = await own('2310', 'Members deposits', 'liability');
      const fuel = await own('5400', 'Fuel', 'expense');
      const posted = await db.query(
        `SELECT p.outcome FROM ledger.ledgers l,
                LATERAL ledger.post_entry(l.id, 'fuel', 'manual', CURRENT_DATE, 'Fuel', NULL, NULL, $2, NULL, NULL) p
          WHERE l.merchant_id = $1`,
        [
          merchant,
          JSON.stringify([
            { accountId: fuel, side: 'debit', amountMinor: '700' },
            { accountId: deposits, side: 'credit', amountMinor: '700' },
          ]),
        ],
      );
      expect(posted.rows).toEqual([{ outcome: 'ok' }]);
      const accounts = async () =>
        (
          await db.query(
            `SELECT a.id, a.code, a.name, a.is_system, p.balance_minor::text AS balance
               FROM ledger.accounts a JOIN ledger.balance_projection p ON p.account_id = a.id
              WHERE a.merchant_id = $1 AND a.code IN ('2310', '5400', '2319', '5490') ORDER BY a.code`,
            [merchant],
          )
        ).rows;

      expect(() => migrateDeploy(name)).toThrow(/already use code 2310 or 5400/);
      expect(await accounts()).toEqual([
        { id: deposits, code: '2310', name: 'Members deposits', is_system: false, balance: '700' },
        { id: fuel, code: '5400', name: 'Fuel', is_system: false, balance: '700' },
      ]);

      for (const [id, code] of [
        [deposits, '2319'],
        [fuel, '5490'],
      ])
        await db.query(`UPDATE ledger.accounts SET code = $2 WHERE id = $1 AND NOT is_system`, [id, code]);
      expect(runPrisma(['migrate', 'resolve', '--rolled-back', stopped], name).status).toBe(0);
      migrateDeploy(name);
      expect(await accounts()).toEqual([
        expect.objectContaining({ code: '2310', is_system: true, balance: '0' }),
        { id: deposits, code: '2319', name: 'Members deposits', is_system: false, balance: '700' },
        expect.objectContaining({ code: '5400', is_system: true, balance: '0' }),
        { id: fuel, code: '5490', name: 'Fuel', is_system: false, balance: '700' },
      ]);
    } finally {
      await db.end();
      await dropTestDatabase(name);
    }
  }, 300_000);

  // docs/architecture/OPENING_BALANCES.md: the operator agrees a free code with the business, changes that one
  // account's code, marks the stopped migration rolled back and deploys again.
  it('stops on 3200, and goes on once the business’s account has another code, its money where it was', async () => {
    const stopped = '20261224050080_ledger_opening_balances_account';
    const name = await createTestDatabase();
    const db = new pg.Client(connectionConfig('migrator', name));
    try {
      deployOldMigrations(name);
      await db.connect();
      const { rows } = await db.query(`SELECT merchant_id FROM identity.signup_merchant_owner($1, $2, $3)`, [
        email('owner'),
        ARGON,
        'Upgrade D',
      ]);
      const merchant = rows[0].merchant_id as string;
      const own = (
        await db.query(
          `WITH added AS (
             INSERT INTO ledger.accounts (merchant_id, ledger_id, code, name, type)
             SELECT merchant_id, id, '3200', 'Partner capital', 'equity' FROM ledger.ledgers WHERE merchant_id = $1
             RETURNING id, merchant_id)
           INSERT INTO ledger.balance_projection (account_id, merchant_id) SELECT id, merchant_id FROM added
           RETURNING account_id`,
          [merchant],
        )
      ).rows[0].account_id as string;
      expect(() => migrateDeploy(name)).toThrow(/already use code 3200/);
      const coded = async () =>
        (
          await db.query(
            `SELECT id, code, name, is_system FROM ledger.accounts
              WHERE merchant_id = $1 AND code IN ('3200', '3290') ORDER BY code`,
            [merchant],
          )
        ).rows;
      // Stopped, with nothing renumbered or added.
      expect(await coded()).toEqual([{ id: own, code: '3200', name: 'Partner capital', is_system: false }]);

      await db.query(`UPDATE ledger.accounts SET code = '3290' WHERE id = $1 AND NOT is_system`, [own]);
      expect(runPrisma(['migrate', 'resolve', '--rolled-back', stopped], name).status).toBe(0);
      migrateDeploy(name);
      expect(await coded()).toEqual([
        expect.objectContaining({ code: '3200', name: 'Opening balances', is_system: true }),
        { id: own, code: '3290', name: 'Partner capital', is_system: false },
      ]);
    } finally {
      await db.end();
      await dropTestDatabase(name);
    }
  }, 300_000);
});

describe('the upgrade and invoices issued before they had numbers', () => {
  it('numbers them in the order they were made, and goes on from there', async () => {
    const name = await createTestDatabase();
    const db = new pg.Client(connectionConfig('migrator', name));
    try {
      deployOldMigrations(name, '20261230000100_billing_invoice_numbers');
      await db.connect();
      const merchant = (
        await db.query(`SELECT merchant_id FROM identity.signup_merchant_owner($1, $2, $3)`, [
          email('owner'),
          ARGON,
          'Upgrade Numbers',
        ])
      ).rows[0].merchant_id as string;
      const subscription = (
        await db.query(
          `INSERT INTO billing.subscriptions (merchant_id, status, trial_ends_on, anchor_day, next_invoice_on)
           VALUES ($1, 'active', '2026-01-01', 1, '2099-01-01') RETURNING id`,
          [merchant],
        )
      ).rows[0].id as string;
      // made in an order that is not the order of their billing dates
      for (const [billingOn, made] of [
        ['2026-03-01', '2026-01-03'],
        ['2026-02-01', '2026-01-01'],
        ['2026-04-01', '2026-01-02'],
      ])
        await db.query(
          `INSERT INTO billing.invoices
             (merchant_id, subscription_id, billing_on, period_end, agents_counted, amount_minor, created_at)
           VALUES ($1, $2, $3::date, $3::date + 27, 0, 500000, $4::timestamptz)`,
          [merchant, subscription, billingOn, made],
        );
      migrateDeploy(name);
      const { rows } = await db.query(
        `SELECT billing_on::text AS billing_on, number::int AS number FROM billing.invoices ORDER BY number`,
      );
      expect(rows).toEqual([
        { billing_on: '2026-02-01', number: 1 },
        { billing_on: '2026-04-01', number: 2 },
        { billing_on: '2026-03-01', number: 3 },
      ]);
      expect((await db.query(`SELECT last_number::int AS n FROM billing.invoice_counter`)).rows[0].n).toBe(3);
    } finally {
      await db.end();
      await dropTestDatabase(name);
    }
  }, 180_000);
});

describe('the upgrade and billing that happened before it was told of', () => {
  it('marks earlier payments and price changes as told, so that none is announced', async () => {
    const name = await createTestDatabase();
    const db = new pg.Client(connectionConfig('migrator', name));
    try {
      deployOldMigrations(name, '20261229000100_billing_more_notice_kinds');
      await db.connect();
      const merchant = (
        await db.query(`SELECT merchant_id FROM identity.signup_merchant_owner($1, $2, $3)`, [
          email('owner'),
          ARGON,
          'Upgrade Notices',
        ])
      ).rows[0].merchant_id as string;
      const subscription = (
        await db.query(
          `INSERT INTO billing.subscriptions (merchant_id, status, trial_ends_on, anchor_day, next_invoice_on)
           VALUES ($1, 'active', '2026-01-01', 1, '2099-01-01') RETURNING id`,
          [merchant],
        )
      ).rows[0].id as string;
      const invoice = (
        await db.query(
          `INSERT INTO billing.invoices
             (merchant_id, subscription_id, billing_on, period_end, agents_counted, amount_minor)
           VALUES ($1, $2, '2026-02-01', '2026-02-28', 0, 500000) RETURNING id`,
          [merchant, subscription],
        )
      ).rows[0].id as string;
      const payment = (
        await db.query(
          `INSERT INTO billing.payments
             (merchant_id, invoice_id, amount_minor, method, reference, idem_key, submitted_by_identity_id,
              submitted_by_audience)
           SELECT $1, $2, 500000, 'cash', 'UPGRADE-1', 'upgrade-notices-1', identity_id, 'merchant'
             FROM tenancy.merchant_memberships WHERE merchant_id = $1 RETURNING id`,
          [merchant, invoice],
        )
      ).rows[0].id as string;
      const price = (
        await db.query(
          `INSERT INTO billing.custom_prices (merchant_id, subscription_id, price_minor)
           VALUES ($1, $2, 9000000) RETURNING id`,
          [merchant, subscription],
        )
      ).rows[0].id as string;
      migrateDeploy(name);
      const { rows } = await db.query(
        `SELECT kind, subject_id, event_id FROM billing.queued_notices WHERE merchant_id = $1 ORDER BY kind`,
        [merchant],
      );
      // marked, with no event: nothing is sent
      expect(rows).toEqual([
        { kind: 'payment_submitted', subject_id: payment, event_id: null },
        { kind: 'price_changed', subject_id: price, event_id: null },
      ]);
    } finally {
      await db.end();
      await dropTestDatabase(name);
    }
  }, 180_000);
});
