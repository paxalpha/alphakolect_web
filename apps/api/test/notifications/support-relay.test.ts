import { createHash, randomBytes } from 'node:crypto';
import { connectionUrl, createTestDatabase, dropTestDatabase, migrateDeploy } from '@alphakolect/db/testing';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { relayTick, runRelayPass } from '../../src/modules/notifications/relay.js';
import { RULES, type Rules } from '../../src/modules/notifications/rules.js';
import { createDb, type Db } from '../../src/platform/db.js';

// A real support ticket's notice through the relay's own code, its real rules and its own role: when dispatch fails or
// the relay is held, when a delivery is repeated, and when retention ends. A database of its own (the relay claims
// every due event). The browser test covers the running process and a hold on the screens.

let database = '';
let db: Db;
let owner: pg.Client;
let app: pg.Client;
let session = '';
let owners = 0;

const hash = () => createHash('sha256').update(randomBytes(32)).digest('hex');
const ARGON = '$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ$x';
const one = async (sql: string, params: unknown[] = []) => (await owner.query(sql, params)).rows[0];

beforeAll(async () => {
  database = await createTestDatabase();
  migrateDeploy(database);
  db = createDb(connectionUrl('platform', database));
  owner = new pg.Client({ connectionString: connectionUrl('migrator', database) });
  app = new pg.Client({ connectionString: connectionUrl('app', database) });
  await Promise.all([owner.connect(), app.connect()]);

  // a platform admin to be told, and a business whose owner asks
  const admin = await one(`SELECT identity.bootstrap_super_admin('relay-admin@example.test', true) AS id`);
  owners = admin.id ? 1 : 0;
  const s = (
    await app.query(
      `SELECT * FROM identity.signup_merchant_owner('relay-owner@example.test', $1, 'Relay Ltd')`,
      [ARGON],
    )
  ).rows[0];
  const token = hash();
  await app.query(`SELECT identity.issue_one_time_token($1, 'email_verification', $2, 3600, NULL)`, [
    s.identity_id,
    token,
  ]);
  await app.query(`SELECT identity.verify_email($1)`, [token]);
  await owner.query(
    `INSERT INTO identity.totp_credentials (identity_id, secret_ciphertext, secret_key_id, confirmed_at)
     VALUES ($1, decode(repeat('00', 48), 'hex'), 'test', now())`,
    [s.identity_id],
  );
  const membership = await one(`SELECT id FROM tenancy.merchant_memberships WHERE identity_id = $1`, [
    s.identity_id,
  ]);
  session = (
    await app.query(
      `SELECT * FROM identity.create_session($1, 'merchant', $2, 'full', $3, 86400, 1209600, NULL, NULL)`,
      [s.identity_id, membership.id, hash()],
    )
  ).rows[0].session_id as string;
}, 180_000);

beforeEach(async () => {
  await owner.query(`TRUNCATE notifications.notifications, support.messages, support.tickets`);
  await owner.query(`TRUNCATE jobs.outbox_events, jobs.dedupe_keys, jobs.subject_sequences`);
  await owner.query(`SELECT jobs.relay_release((SELECT epoch FROM jobs.relay_state))`);
});

afterAll(async () => {
  await db.close();
  await Promise.all([owner.end(), app.end()]);
  await dropTestDatabase(database);
});

const open = async () =>
  (
    await app.query(`SELECT * FROM support.open_ticket($1, 'account', 'Relay', 'Words', $2)`, [
      session,
      `relay-${hash().slice(0, 12)}`,
    ])
  ).rows[0].outcome as string;
const silent = { info: () => {}, warn: () => {}, error: () => {} };
const notices = async () => Number((await one(`SELECT count(*) AS n FROM notifications.notifications`)).n);
const tickets = async () => Number((await one(`SELECT count(*) AS n FROM support.tickets`)).n);
const event = async () => one(`SELECT state, attempts, error_code FROM jobs.outbox_events`);

const failing: Rules = {
  'support.ticket.opened.v1': [
    {
      id: 'team',
      permission: 'platform.support.manage',
      title: () => {
        throw new Error('the template is broken');
      },
      body: () => 'b',
    },
  ],
};

describe('a ticket’s notice', () => {
  it('a failed dispatch keeps the ticket and the event; after the fix it arrives once per person', async () => {
    expect(owners).toBe(1);
    expect(await open()).toBe('ok');
    await runRelayPass(db, failing, silent);
    expect(await tickets()).toBe(1);
    expect(await notices()).toBe(0);
    expect(await event()).toEqual({ state: 'pending', attempts: 1, error_code: 'render_failed' });

    await owner.query(`UPDATE jobs.outbox_events SET due_at = now()`);
    await runRelayPass(db, RULES, silent);
    await runRelayPass(db, RULES, silent);
    expect(await notices()).toBe(1);
    expect(await event()).toMatchObject({ state: 'dispatched', attempts: 2 });
  });

  it('while the relay is held the ticket is saved and nothing is lost; after release it arrives once', async () => {
    const said = { held: false };
    await owner.query(`SELECT jobs.relay_hold('test')`);
    expect(await open()).toBe('ok');
    for (let i = 0; i < 3; i++) await relayTick(db, RULES, silent, said);
    expect([await tickets(), await notices(), said.held]).toEqual([1, 0, true]);

    await owner.query(`SELECT jobs.relay_release((SELECT epoch FROM jobs.relay_state))`);
    for (let i = 0; i < 3; i++) await relayTick(db, RULES, silent, said);
    expect(await notices()).toBe(1);
  });

  it('a delivery repeated, or taken up again after a lost lease, tells no one twice', async () => {
    await open();
    const claimed = await db.query<{ event_id: string; lease_token: string }>(
      'SELECT event_id, lease_token FROM jobs.claim_events(10, 60)',
    );
    const notice = JSON.stringify([
      { ruleId: 'team', permission: 'platform.support.manage', type: 't', title: 't', body: 'b' },
    ]);
    const record = async () =>
      (
        await db.query<{ n: number }>('SELECT jobs.record_event_dispatched($1, $2, $3::jsonb) AS n', [
          claimed[0]!.event_id,
          claimed[0]!.lease_token,
          notice,
        ])
      )[0]!.n;
    expect(await record()).toBe(1);
    expect(await record()).toBe(-1);
    // a worker that died after writing, seen again: the event made pending once more still writes nothing new
    await owner.query(`UPDATE jobs.outbox_events SET state = 'pending', terminal_at = NULL, due_at = now()`);
    await runRelayPass(db, RULES, silent);
    expect(await notices()).toBe(1);
  });

  it('reaches only those who can open the ticket: the branch’s members, and members of all branches', async () => {
    const merchant = (await one(`SELECT merchant_id AS id FROM tenancy.merchant_memberships LIMIT 1`)).id;
    const branch = async (name: string) =>
      (
        await one(`INSERT INTO tenancy.branches (merchant_id, name) VALUES ($1, $2) RETURNING id`, [
          merchant,
          name,
        ])
      ).id as string;
    const [north, south] = [await branch('North'), await branch('South')];
    const role = (
      await one(`INSERT INTO tenancy.roles (merchant_id, name) VALUES ($1, 'Desk') RETURNING id`, [merchant])
    ).id;
    await owner.query(
      `INSERT INTO tenancy.role_permissions (merchant_id, role_id, permission) VALUES ($1, $2, 'merchant.support.read')`,
      [merchant, role],
    );
    const staff = async (name: string, at: string) =>
      (
        await one(
          `WITH i AS (INSERT INTO identity.identities (email, email_verified_at, password_hash)
                      VALUES ($1, now(), $2) RETURNING id)
           INSERT INTO tenancy.merchant_memberships (merchant_id, identity_id, kind, role_id, branch_id)
           SELECT $3, i.id, 'staff', $4, $5 FROM i RETURNING identity_id`,
          [`${name}@example.test`, ARGON, merchant, role, at],
        )
      ).identity_id as string;
    const inNorth = await staff('north', north);
    await staff('south', south);
    const everyone = (
      await one(`SELECT identity_id AS id FROM tenancy.merchant_memberships WHERE kind = 'owner'`)
    ).id;

    const told = async (branchId: string | null) => {
      await owner.query(`TRUNCATE notifications.notifications`);
      await owner.query(`TRUNCATE jobs.outbox_events, jobs.dedupe_keys, jobs.subject_sequences`);
      await owner.query(
        `SELECT jobs.enqueue_event('support.message.added', 1, $1, 'ticket:x', 1, $2, current_date, $3::jsonb)`,
        [
          merchant,
          `branch-${branchId}`,
          JSON.stringify({ ticketId: merchant, ...(branchId ? { branchId } : {}) }),
        ],
      );
      await runRelayPass(db, RULES, silent);
      const rows = await owner.query(`SELECT identity_id FROM notifications.notifications`);
      return rows.rows.map((r) => r.identity_id).sort();
    };
    expect(await told(north)).toEqual([everyone, inNorth].sort());
    expect(await told(null)).toEqual([everyone]);
  });

  it('is removed by the clean-up at its limits like any other', async () => {
    await open();
    await runRelayPass(db, RULES, silent);
    const purge = async () => (await one(`SELECT notifications.purge_old(100) AS n`)).n as number;
    await owner.query(`UPDATE notifications.notifications SET created_at = now() - interval '179 days'`);
    expect(await purge()).toBe(0);
    await owner.query(
      `UPDATE notifications.notifications SET read_at = now() - interval '89 days', created_at = now() - interval '179 days'`,
    );
    expect(await purge()).toBe(0);
    await owner.query(`UPDATE notifications.notifications SET read_at = now() - interval '91 days'`);
    expect(await purge()).toBe(1);
    await open();
    await runRelayPass(db, RULES, silent);
    await owner.query(`UPDATE notifications.notifications SET created_at = now() - interval '181 days'`);
    expect(await purge()).toBe(1);
  });
});
