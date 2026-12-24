import { randomBytes } from 'node:crypto';
import { connectionUrl, createTestDatabase, dropTestDatabase, migrateDeploy } from '@alphakolect/db/testing';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runRelayPass } from '../../src/modules/notifications/relay.js';
import { createDb, type Db } from '../../src/platform/db.js';

// An event that is dead must leave a log line that says which one: the line is how a person goes from the worker's log
// to the event on the platform screen. A database of its own: the outbox is shared state.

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
  } = await owner.query(`SELECT * FROM identity.signup_merchant_owner($1, $2, 'Dead Ltd')`, [
    `dead-${randomBytes(6).toString('hex')}@example.test`,
    '$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ$x',
  ]);
  merchantId = business.merchant_id as string;
  await owner.query(
    `INSERT INTO jobs.event_types (name, schema_version, scope, owner_module, payload_spec)
     VALUES ('harness.tenant_thing', 1, 'tenant', 'harness', '{"note": {"type": "string", "required": true}}')`,
  );
  await owner.query(`SELECT jobs.relay_release((SELECT epoch FROM jobs.relay_state))`);
}, 180_000);
beforeEach(() => owner.query(`TRUNCATE jobs.outbox_events, jobs.dedupe_keys, jobs.subject_sequences`));
afterAll(async () => {
  await db.close();
  await owner.end();
  await dropTestDatabase(database);
});

/** An event that has had `attempts` of its six. */
async function spent(attempts: number) {
  sequence += 1;
  const { rows } = await owner.query(
    `SELECT event_id FROM jobs.enqueue_event('harness.tenant_thing', 1, $1, $2, 1, $3, '2026-12-23', '{"note":"x"}')`,
    [merchantId, `thing:${sequence}`, `key-${sequence}`],
  );
  const id = rows[0].event_id as string;
  await owner.query(`UPDATE jobs.outbox_events SET attempts = $2 WHERE id = $1`, [id, attempts]);
  return id;
}

function recorder() {
  const errors: { obj: Record<string, unknown>; msg: string }[] = [];
  const quiet = () => {};
  const error = (obj: object, msg: string) => void errors.push({ obj: obj as Record<string, unknown>, msg });
  return { errors, logger: { info: quiet, warn: quiet, error } };
}

describe('an event that is dead', () => {
  it('after failing in the relay: the line names it', async () => {
    const id = await spent(5);
    const { errors, logger } = recorder();
    await runRelayPass(db, {}, logger);
    expect(errors).toEqual([
      {
        msg: 'An event could not be dispatched',
        obj: { eventId: id, event: 'harness.tenant_thing.v1', code: 'no_rule', result: 'dead' },
      },
    ]);
  });

  it('after killing its worker every time: one line names it, once', async () => {
    const id = await spent(6);
    const { errors, logger } = recorder();
    await runRelayPass(db, {}, logger);
    await runRelayPass(db, {}, logger);
    expect(errors).toEqual([
      {
        msg: 'An event is dead',
        obj: { eventId: id, event: 'harness.tenant_thing.v1', code: 'attempts_exhausted' },
      },
    ]);
  });

  it('when they cannot be reported: what was claimed is still dispatched', async () => {
    const id = await spent(5);
    const { errors, logger } = recorder();
    await owner.query(`ALTER FUNCTION jobs.report_dead_events(integer) RENAME TO report_dead_events_away`);
    try {
      expect(await runRelayPass(db, {}, logger)).toBe(1);
    } finally {
      await owner.query(`ALTER FUNCTION jobs.report_dead_events_away(integer) RENAME TO report_dead_events`);
    }
    expect(errors.map((line) => [line.msg, line.obj['eventId']])).toEqual([
      ['Dead events could not be reported', undefined],
      ['An event could not be dispatched', id],
    ]);
  });
});
