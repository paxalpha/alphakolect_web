import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { connectionUrl, createTestDatabase, dropTestDatabase, migrateDeploy } from '@alphakolect/db/testing';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadRelayConfig } from '../../src/modules/notifications/config.js';
import { relayTick, runRelayPass } from '../../src/modules/notifications/relay.js';
import { RULES, type Rules } from '../../src/modules/notifications/rules.js';
import { createDb, type Db } from '../../src/platform/db.js';

// The relay against the real schema as its own role, with a synthetic event type and its rules (P12 plan §4.1). A
// database of its own: the outbox is shared state.

const apiDir = fileURLToPath(new URL('../..', import.meta.url));
let database = '';
let db: Db;
let owner: pg.Client;
let merchantId = '';
let sequence = 0;

beforeAll(async () => {
  database = await createTestDatabase();
  migrateDeploy(database);
  db = createDb(connectionUrl('platform', database));
  owner = new pg.Client({ connectionString: connectionUrl('migrator', database) });
  await owner.connect();
  const {
    rows: [business],
  } = await owner.query(`SELECT * FROM identity.signup_merchant_owner($1, $2, 'Relay Ltd')`, [
    `relay-${randomBytes(6).toString('hex')}@example.test`,
    '$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ$x',
  ]);
  merchantId = business.merchant_id as string;
  await owner.query(
    `INSERT INTO jobs.event_types (name, schema_version, scope, owner_module, payload_spec)
     VALUES ('harness.tenant_thing', 1, 'tenant', 'harness', '{"note": {"type": "string", "required": true}}')`,
  );
  await owner.query(`SELECT jobs.relay_release((SELECT epoch FROM jobs.relay_state))`);
}, 180_000);

afterAll(async () => {
  await db.close();
  await owner.end();
  await dropTestDatabase(database);
});

const rules: Rules = {
  'harness.tenant_thing.v1': [
    {
      id: 'team',
      permission: 'merchant.savings.read',
      title: () => 'Something happened',
      body: (payload) => `Note: ${String(payload.note)}`,
    },
  ],
};

async function write(note: string) {
  sequence += 1;
  const { rows } = await owner.query(
    `SELECT event_id FROM jobs.enqueue_event('harness.tenant_thing', 1, $1, 'thing:1', $2, $3, '2026-12-23', $4)`,
    [merchantId, sequence, `key-${sequence}`, JSON.stringify({ note })],
  );
  return rows[0].event_id as string;
}

function recorder() {
  const lines: string[] = [];
  const at = (obj: object, msg: string) => void lines.push(`${msg} ${JSON.stringify(obj)}`);
  return { lines, logger: { info: at, warn: at, error: at } };
}

const event = async (id: string) =>
  (await owner.query(`SELECT state, error_code, attempts FROM jobs.outbox_events WHERE id = $1`, [id]))
    .rows[0];

describe('the relay', () => {
  it('turns an event into the owner’s notice, once, and logs nothing of its content', async () => {
    const id = await write('private-words');
    const { lines, logger } = recorder();
    expect(await runRelayPass(db, rules, logger)).toBe(1);
    expect(await runRelayPass(db, rules, logger)).toBe(0);
    expect(await event(id)).toMatchObject({ state: 'dispatched' });
    const { rows } = await owner.query(`SELECT title, body FROM notifications.notifications`);
    expect(rows).toEqual([{ title: 'Something happened', body: 'Note: private-words' }]);
    expect(lines.join('\n')).not.toContain('private-words');
  });

  it('keeps an event with no rule, or one that fails to render, for a later attempt', async () => {
    const unknown = await write('a');
    await runRelayPass(db, {}, recorder().logger);
    expect(await event(unknown)).toEqual({ state: 'pending', error_code: 'no_rule', attempts: 1 });

    const broken = await write('secret-in-error');
    const { lines, logger } = recorder();
    await runRelayPass(
      db,
      {
        'harness.tenant_thing.v1': [
          {
            ...rules['harness.tenant_thing.v1']![0]!,
            title: (payload) => {
              throw new Error(String(payload.note));
            },
          },
        ],
      },
      logger,
    );
    expect(await event(broken)).toEqual({ state: 'pending', error_code: 'render_failed', attempts: 1 });
    expect(lines.join('\n')).not.toContain('secret-in-error');
  });

  it('delivers each billing event to the business’s owner', async () => {
    const events = [
      'billing.invoice.issued',
      'billing.invoice.due_soon',
      'billing.invoice.cancelled',
      'billing.subscription.restricted',
      'billing.subscription.restored',
    ];
    for (const name of events)
      await owner.query(`SELECT jobs.enqueue_event($1, 1, $2, $3, 1, $3, '2026-12-24', '{}')`, [
        name,
        merchantId,
        `billing:${name}`,
      ]);
    await runRelayPass(db, RULES, recorder().logger);
    const { rows } = await owner.query(
      `SELECT n.type, m.kind FROM notifications.notifications n
         JOIN tenancy.merchant_memberships m ON m.identity_id = n.identity_id AND m.merchant_id = n.merchant_id
        WHERE n.type LIKE 'billing.%' ORDER BY n.type`,
    );
    expect(rows).toEqual([...events].sort().map((type) => ({ type, kind: 'owner' })));
  });
});

describe('what the relay says', () => {
  const state = () => ({ held: false });

  it('says once that it is held, and once that it runs again', async () => {
    const said = state();
    const { lines, logger } = recorder();
    await owner.query(`SELECT jobs.relay_hold('test')`);
    for (let i = 0; i < 3; i++) await relayTick(db, rules, logger, said);
    expect(lines).toEqual(['Relay is held: nothing is claimed {}']);
    await owner.query(`SELECT jobs.relay_release((SELECT epoch FROM jobs.relay_state))`);
    for (let i = 0; i < 3; i++) await relayTick(db, rules, logger, said);
    expect(lines.filter((line) => line.startsWith('Relay is'))).toEqual([
      'Relay is held: nothing is claimed {}',
      'Relay is running again {}',
    ]);
    expect(lines.join('\n')).not.toContain('A relay pass failed');
  });

  it('reports a real failure every time', async () => {
    const broken: Db = { ...db, query: () => Promise.reject(new Error('the database is away')) };
    const { lines, logger } = recorder();
    const said = state();
    await relayTick(broken, rules, logger, said);
    await relayTick(broken, rules, logger, said);
    expect(lines.filter((line) => line.startsWith('A relay pass failed'))).toHaveLength(2);
  });

  it('warns, with the event’s name only, when an event reaches nobody', async () => {
    await owner.query(
      `INSERT INTO jobs.event_types (name, schema_version, scope, owner_module, payload_spec)
       VALUES ('harness.platform_thing', 1, 'platform', 'harness', '{"note": {"type": "string"}}')`,
    );
    await owner.query(
      `SELECT jobs.enqueue_event('harness.platform_thing', 1, NULL, 'p:1', 1, 'p-1', '2026-12-23', '{"note":"quiet"}')`,
    );
    const warnings: string[] = [];
    await runRelayPass(
      db,
      {
        'harness.platform_thing.v1': [
          { id: 'none', permission: 'platform.audit.read', title: () => 't', body: () => 'b' },
        ],
      },
      {
        info: () => {},
        warn: (obj, msg) => void warnings.push(`${msg} ${JSON.stringify(obj)}`),
        error: () => {},
      },
    );
    expect(warnings).toEqual(['An event reached nobody {"event":"harness.platform_thing.v1"}']);
  });
});

// After the case above that expects nobody to be there: this one leaves platform staff in the database.
describe('a change to the payment account', () => {
  it('tells whoever holds a billing permission at delivery of each step, once each', async () => {
    const member = async (role: 'super_admin' | 'support', grants: string[] = []) => {
      const {
        rows: [identity],
      } = await owner.query(
        `INSERT INTO identity.identities (email, email_verified_at) VALUES ($1, now()) RETURNING id`,
        [`relay-team-${randomBytes(6).toString('hex')}@example.test`],
      );
      const {
        rows: [membership],
      } = await owner.query(
        `INSERT INTO identity.platform_memberships (identity_id, role) VALUES ($1, $2) RETURNING id`,
        [identity.id, role],
      );
      for (const grant of grants)
        await owner.query(
          `INSERT INTO identity.platform_membership_grants (platform_membership_id, permission) VALUES ($1, $2)`,
          [membership.id, grant],
        );
      return identity.id as string;
    };
    // a super admin holds every billing permission, and still gets one notice of each
    const admin = await member('super_admin');
    const reader = await member('support', ['platform.billing.read']);
    await member('support', ['platform.audit.read']);
    // no longer a member, or no longer holding the permission when the notice is delivered
    const left = await member('support', ['platform.billing.read']);
    const revoked = await member('support', ['platform.billing.account']);
    const events = ['billing.account.proposed', 'billing.account.confirmed', 'billing.account.hidden'];
    for (const name of events)
      await owner.query(`SELECT jobs.enqueue_event($1, 1, NULL, $2, 1, $2, '2026-12-26', '{}')`, [
        name,
        `billing:account:relay:${name}`,
      ]);
    await owner.query(
      `UPDATE identity.platform_memberships SET status = 'deactivated', deactivated_at = now()
        WHERE identity_id = $1`,
      [left],
    );
    await owner.query(
      `DELETE FROM identity.platform_membership_grants g USING identity.platform_memberships m
        WHERE g.platform_membership_id = m.id AND m.identity_id = $1`,
      [revoked],
    );
    await runRelayPass(db, RULES, recorder().logger);
    const { rows } = await owner.query(
      `SELECT identity_id, type FROM notifications.notifications WHERE type LIKE 'billing.account.%'`,
    );
    expect(rows.map((r) => `${r.identity_id} ${r.type}`).sort()).toEqual(
      [admin, reader].flatMap((who) => events.map((type) => `${who} ${type}`)).sort(),
    );
  });
});

describe('its configuration and process', () => {
  const url = 'postgresql://alphakolect_platform:x@127.0.0.1:5432/a';

  it('needs its own database and refuses another’s credentials without printing them', () => {
    expect(loadRelayConfig({ PLATFORM_DATABASE_URL: url })).toMatchObject({ passMs: 5000 });
    for (const name of ['DATABASE_URL', 'CORE_JOBS_DATABASE_URL', 'TRANSACTPAY_KEY', 'MAIL_FROM']) {
      const load = () => loadRelayConfig({ PLATFORM_DATABASE_URL: url, [name]: 'do-not-print' });
      expect(load).toThrow(name);
      expect(load).not.toThrow('do-not-print');
    }
  });

  it('refuses another role’s connection, with 78', () => {
    const result = spawnSync(
      process.execPath,
      ['--conditions=@alphakolect/source', '--import', 'tsx', 'src/relay-worker.ts'],
      {
        cwd: apiDir,
        env: {
          PATH: process.env.PATH ?? '',
          HOME: process.env.HOME ?? '',
          SystemRoot: process.env.SystemRoot ?? '',
          PLATFORM_DATABASE_URL: connectionUrl('core_jobs', database),
        },
        encoding: 'utf8',
        timeout: 60_000,
      },
    );
    expect(result.status).toBe(78);
    expect(result.stderr).toContain('must connect as alphakolect_platform');
  }, 90_000);
});
