import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { connectAs, expectSqlState, SQLSTATE } from './support/db.js';
import { FIXTURE } from './support/fixtures.js';
import {
  claim,
  clearOutbox,
  complete,
  enqueue,
  type Enqueue,
  hold,
  PLATFORM_EVENT,
  release,
  resetOutbox,
  retry,
  TENANT_EVENT,
} from './support/outbox.js';

// The outbox against the real schema (P12 plan §6.5, §12.1.2; O-1 to O-6, J02-E1). The two-connection cases are in
// jobs-races.test.ts.

const A = FIXTURE.A.merchantId;
const B = FIXTURE.B.merchantId;
const NOT_RUNNING = '55000';

let owner: pg.Client;
let app: pg.Client;
let worker: pg.Client;
let readonly: pg.Client;

beforeAll(async () => {
  [owner, app, worker, readonly] = await Promise.all([
    connectAs('migrator'),
    connectAs('app'),
    connectAs('worker'),
    connectAs('readonly'),
  ]);
});
beforeEach(() => resetOutbox(owner));
afterAll(async () => {
  await clearOutbox(owner);
  await Promise.all([owner, app, worker, readonly].map((c) => c.end()));
});

const counts = async () =>
  (
    await owner.query(`SELECT (SELECT count(*)::int FROM jobs.outbox_events) AS events,
                              (SELECT count(*)::int FROM jobs.dedupe_keys) AS keys,
                              (SELECT coalesce(sum(last_sequence), 0)::int FROM jobs.subject_sequences) AS sequences`)
  ).rows[0] as { events: number; keys: number; sequences: number };
const NOTHING = { events: 0, keys: 0, sequences: 0 };

const row = async (id: string) =>
  (await owner.query(`SELECT * FROM jobs.outbox_events WHERE id = $1`, [id])).rows[0];

const merchantName = async () =>
  (await owner.query(`SELECT name FROM tenancy.merchants WHERE id = $1`, [A])).rows[0].name as string;

/** A producer's transaction: its own change, then the event, then `end`. */
async function producing(end: 'COMMIT' | 'ROLLBACK', name: string, event: Enqueue) {
  await owner.query('BEGIN');
  try {
    await owner.query(`UPDATE tenancy.merchants SET name = $2 WHERE id = $1`, [A, name]);
    await enqueue(owner, event);
    await owner.query(end);
  } catch (error) {
    await owner.query('ROLLBACK');
    throw error;
  }
}

describe('an event belongs to its producer’s transaction (E1)', () => {
  it('commits with the business change, and a rollback leaves neither', async () => {
    const before = await merchantName();
    await producing('ROLLBACK', 'Changed', { merchantId: A });
    expect(await merchantName()).toBe(before);
    expect(await counts()).toEqual(NOTHING);

    try {
      await producing('COMMIT', 'Changed', { merchantId: A });
      expect(await merchantName()).toBe('Changed');
      expect(await counts()).toEqual({ events: 1, keys: 1, sequences: 1 });
    } finally {
      await owner.query(`UPDATE tenancy.merchants SET name = $2 WHERE id = $1`, [A, before]);
    }
  });

  it('a refused event takes the business change with it', async () => {
    const before = await merchantName();
    await expectSqlState(
      producing('COMMIT', 'Changed', { merchantId: A, sequence: 7 }),
      SQLSTATE.checkViolation,
    );
    expect(await merchantName()).toBe(before);
    expect(await counts()).toEqual(NOTHING);
  });
});

describe('dedupe (O-1, O-2)', () => {
  const first = '{"note":"hello","count":1}';

  it('the same call returns the same event, whatever the order of members or the spelling of a number', async () => {
    const one = await enqueue(owner, { merchantId: A, payload: first });
    expect(one.outcome).toBe('enqueued');
    const again = await enqueue(owner, { merchantId: A, payload: '{"count":1.0,"note":"hello"}' });
    expect(again).toEqual({ event_id: one.event_id, outcome: 'duplicate' });
    expect(await counts()).toEqual({ events: 1, keys: 1, sequences: 1 });
  });

  it('a replay after the event row is gone still returns the original and creates nothing', async () => {
    const one = await enqueue(owner, { merchantId: A });
    await owner.query(`DELETE FROM jobs.outbox_events`);
    expect(await enqueue(owner, { merchantId: A })).toEqual({ event_id: one.event_id, outcome: 'duplicate' });
    expect(await counts()).toEqual({ events: 0, keys: 1, sequences: 1 });
  });

  it('the same key with different content is refused and changes nothing', async () => {
    await enqueue(owner, { merchantId: A, payload: first });
    const before = await counts();
    const others: Partial<Enqueue>[] = [
      { payload: '{"note":"other","count":1}' },
      { payload: '{"note":"hello"}' },
      { subject: 'thing:2' },
      { sequence: 2 },
      { on: '2026-12-23' },
    ];
    for (const other of others) {
      const error = await expectSqlState(
        enqueue(owner, { merchantId: A, payload: first, ...other }),
        SQLSTATE.uniqueViolation,
      );
      expect(error.message).toBe('JOBS_DEDUPE_PAYLOAD_CONFLICT');
    }
    expect(await counts()).toEqual(before);
  });
});

describe('one business never meets another’s event (O-3)', () => {
  it('the same key and subject in two businesses, and on the platform, are three events', async () => {
    const a = await enqueue(owner, { merchantId: A });
    const b = await enqueue(owner, { merchantId: B });
    const p = await enqueue(owner, { merchantId: null, name: PLATFORM_EVENT });
    expect([a.outcome, b.outcome, p.outcome]).toEqual(['enqueued', 'enqueued', 'enqueued']);
    expect(new Set([a.event_id, b.event_id, p.event_id]).size).toBe(3);
    expect((await row(a.event_id)).merchant_id).toBe(A);
    expect((await row(b.event_id)).merchant_id).toBe(B);
    // and each replays its own
    expect(await enqueue(owner, { merchantId: B })).toEqual({ event_id: b.event_id, outcome: 'duplicate' });
  });

  it('under a business’s session, only that business’s events; a payload may name no other', async () => {
    await owner.query('BEGIN');
    try {
      await owner.query(`SELECT set_config('app.merchant_id', $1, true)`, [A]);
      await owner.query('SAVEPOINT s');
      for (const merchantId of [B, null]) {
        await expectSqlState(
          enqueue(owner, { merchantId, name: merchantId ? TENANT_EVENT : PLATFORM_EVENT }),
          SQLSTATE.checkViolation,
        );
        await owner.query('ROLLBACK TO SAVEPOINT s');
      }
      expect((await enqueue(owner, { merchantId: A })).outcome).toBe('enqueued');
    } finally {
      await owner.query('ROLLBACK');
    }
    await expectSqlState(
      enqueue(owner, { merchantId: A, payload: `{"note":"x","merchantId":"${B}"}` }),
      SQLSTATE.checkViolation,
    );
    expect(await counts()).toEqual(NOTHING);
  });
});

describe('the dense per-subject sequence (O-4)', () => {
  it('starts at 1 and takes no gap, repeat or regression', async () => {
    await expectSqlState(enqueue(owner, { merchantId: A, sequence: 2 }), SQLSTATE.checkViolation);
    await enqueue(owner, { merchantId: A, sequence: 1, key: 'k1' });
    await enqueue(owner, { merchantId: A, sequence: 2, key: 'k2' });
    for (const [sequence, key] of [
      [4, 'gap'],
      [2, 'repeat'],
      [1, 'regress'],
    ] as const) {
      const error = await expectSqlState(
        enqueue(owner, { merchantId: A, sequence, key }),
        SQLSTATE.checkViolation,
      );
      expect(error.message).toContain('JOBS_SEQUENCE_REJECTED');
    }
    expect(await counts()).toEqual({ events: 2, keys: 2, sequences: 2 });
    // another subject has its own counter
    expect((await enqueue(owner, { merchantId: A, subject: 'thing:2', key: 'k3' })).outcome).toBe('enqueued');
  });
});

describe('the closed catalog', () => {
  it.each<[string, Partial<Enqueue>]>([
    ['an unknown name', { name: 'harness.unknown' }],
    ['an unknown version', { version: 2 }],
    ['a version suffix on the name', { name: `${TENANT_EVENT}.v1` }],
    ['a field the spec does not allow', { payload: '{"note":"x","phone":"0800"}' }],
    ['a missing required field', { payload: '{}' }],
    ['a string too long', { payload: `{"note":"${'x'.repeat(21)}"}` }],
    ['a number for a string', { payload: '{"note":5}' }],
    ['a fraction for an integer', { payload: '{"note":"x","count":1.5}' }],
    ['a string for a boolean', { payload: '{"note":"x","flag":"true"}' }],
    ['a malformed uuid', { payload: '{"note":"x","ref":"not-a-uuid"}' }],
    ['an explicit null', { payload: '{"note":"x","count":null}' }],
    ['a payload that is no object', { payload: '["x"]' }],
    ['a key with a space', { key: 'a b' }],
  ])('refuses %s', async (_what, event) => {
    await expectSqlState(enqueue(owner, { merchantId: A, ...event }), SQLSTATE.checkViolation);
    expect(await counts()).toEqual(NOTHING);
  });

  it('a business event needs its business and a platform event takes none', async () => {
    await expectSqlState(enqueue(owner, { merchantId: null }), SQLSTATE.checkViolation);
    await expectSqlState(enqueue(owner, { merchantId: A, name: PLATFORM_EVENT }), SQLSTATE.checkViolation);
    expect(await counts()).toEqual(NOTHING);
  });
});

describe('no role but the owner (O-5, §12.1.2 R6)', () => {
  const CALLS = [
    `SELECT jobs.enqueue_event('${TENANT_EVENT}', 1, NULL, 's', 1, 'k', '2026-12-22', '{}')`,
    `SELECT jobs.claim_events(1, 1)`,
    `SELECT jobs.complete_event(NULL, NULL)`,
    `SELECT jobs.retry_event(NULL, NULL, 'x_y')`,
    `SELECT jobs.purge_terminal(1)`,
    `SELECT jobs.purge_dedupe_keys(1)`,
    `SELECT jobs.relay_state()`,
    `SELECT * FROM jobs.outbox_events`,
    `SELECT * FROM jobs.dedupe_keys`,
    `UPDATE jobs.relay_state SET state = 'running'`,
    `INSERT INTO jobs.subject_sequences VALUES ('s', 1)`,
  ];

  it.each(['app', 'worker', 'readonly'] as const)('%s can call nothing and touch nothing', async (role) => {
    const client = { app, worker, readonly }[role];
    for (const sql of CALLS) await expectSqlState(client.query(sql), SQLSTATE.insufficientPrivilege);
  });

  it('every function is a definer function of the owner’s with a fixed path', async () => {
    const { rows } = await owner.query(
      `SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'jobs'
          AND (NOT p.prosecdef OR pg_get_userbyid(p.proowner) <> 'alphakolect_migrator' OR p.proconfig IS NULL)`,
    );
    expect(rows).toEqual([]);
  });

  it('only the scheduler’s, the relay’s and the platform’s two reads and requeue have a grantee besides the owner', async () => {
    const { rows } = await owner.query(
      `SELECT p.proname, pg_get_userbyid(a.grantee) AS grantee
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace,
              LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
        WHERE n.nspname = 'jobs' AND a.grantee <> p.proowner
        ORDER BY 1, 2`,
    );
    expect(rows.map((r) => `${r.proname}:${r.grantee}`)).toEqual([
      'claim_events:alphakolect_platform',
      'claim_schedule:alphakolect_core_jobs',
      'list_dead_events:alphakolect_app',
      'list_scheduled_tasks:alphakolect_app',
      'record_event_dispatched:alphakolect_platform',
      'record_schedule_failure:alphakolect_core_jobs',
      'record_schedule_run:alphakolect_core_jobs',
      'report_dead_events:alphakolect_platform',
      'requeue_dead_event:alphakolect_app',
      'retry_event:alphakolect_platform',
      'run_notice_task:alphakolect_core_jobs',
      'run_scheduled_task:alphakolect_core_jobs',
    ]);
  });
});

describe('claims, leases and the relay’s epoch (J-02, J02-E1)', () => {
  const one = () => enqueue(owner, { merchantId: A });

  it('a held relay gives nothing, and the bounds are enforced', async () => {
    await one();
    for (const [limit, lease] of [
      [0, 60],
      [101, 60],
      [1, 0],
      [1, 301],
    ] as const) {
      await expectSqlState(claim(owner, limit, lease), SQLSTATE.checkViolation);
    }
    await hold(owner);
    await expectSqlState(claim(owner), NOT_RUNNING);
  });

  it('a leased event is not claimed again until its lease ends; then the old token is worth nothing', async () => {
    const { event_id } = await one();
    const [first] = await claim(owner);
    expect(first).toMatchObject({ event_id, merchant_id: A, event_name: TENANT_EVENT, sequence: 1 });
    expect(await claim(owner)).toEqual([]);

    await owner.query(`UPDATE jobs.outbox_events SET lease_until = now() - interval '1 second'`);
    expect(await complete(owner, first!)).toBe('stale');
    const [second] = await claim(owner);
    expect(second!.event_id).toBe(event_id);
    expect(second!.lease_token).not.toBe(first!.lease_token);
    expect(await complete(owner, first!)).toBe('stale');
    expect(await complete(owner, second!)).toBe('dispatched');
    expect(await complete(owner, second!)).toBe('stale');
    expect(await row(event_id)).toMatchObject({ state: 'dispatched', attempts: 2, lease_token: null });
    expect(await claim(owner)).toEqual([]);
  });

  it('a hold voids every lease: after release the old token is refused and the event is claimed afresh', async () => {
    const { event_id } = await one();
    const [old] = await claim(owner);
    const created = (await row(event_id)).created_epoch as string;
    await hold(owner);
    await expectSqlState(complete(owner, old!), NOT_RUNNING);
    await expectSqlState(retry(owner, old!), NOT_RUNNING);
    await release(owner);
    expect(await complete(owner, old!)).toBe('stale');
    const [fresh] = await claim(owner);
    expect(fresh!.event_id).toBe(event_id);
    const after = await row(event_id);
    expect(after.created_epoch).toBe(created);
    expect(Number(after.claimed_epoch)).toBeGreaterThan(Number(created));
  });

  it('after a restore, 470 cleared events of 500 are claimed exactly once; sent and quarantined ones never', async () => {
    await owner.query(
      `INSERT INTO jobs.outbox_events (event_name, schema_version, merchant_id, subject_ref, sequence, dedupe_key,
                                       occurred_on, payload, created_epoch)
       SELECT $1, 1, $2, 'restored:' || g, 1, 'restored:' || g, '2026-12-22', '{"note":"x"}',
              (SELECT epoch FROM jobs.relay_state)
         FROM generate_series(1, 500) g`,
      [TENANT_EVENT, A],
    );
    const leased = [];
    for (let i = 0; i < 5; i++) leased.push(...(await claim(owner, 100, 300)));
    expect(leased).toHaveLength(500);

    await hold(owner);
    await expectSqlState(claim(owner), NOT_RUNNING);
    // the recovery's decisions, as the owner harness: 20 were sent, 10 are unresolved
    await owner.query(
      `UPDATE jobs.outbox_events SET state = 'dispatched', terminal_at = now(), lease_until = NULL, lease_token = NULL
        WHERE id IN (SELECT id FROM jobs.outbox_events ORDER BY id LIMIT 20)`,
    );
    await owner.query(
      `UPDATE jobs.outbox_events SET quarantined_at = now()
        WHERE id IN (SELECT id FROM jobs.outbox_events WHERE state = 'pending' ORDER BY id LIMIT 10)`,
    );
    await release(owner);

    const again = [];
    for (let i = 0; i < 6; i++) again.push(...(await claim(owner, 100, 300)));
    expect(again).toHaveLength(470);
    expect(new Set(again.map((c) => c.event_id)).size).toBe(470);
    expect(await claim(owner)).toEqual([]);
    for (const old of leased.slice(0, 40)) expect(await complete(owner, old)).toBe('stale');
  });
});

describe('retry, backoff and dead-letter', () => {
  const due = async (id: string) =>
    Number(
      (
        await owner.query(
          `SELECT extract(epoch FROM due_at - now()) AS s FROM jobs.outbox_events WHERE id = $1`,
          [id],
        )
      ).rows[0].s,
    );
  const makeDue = () => owner.query(`UPDATE jobs.outbox_events SET due_at = now()`);

  it('backs off further each time, within 20%, and is dead after the sixth attempt', async () => {
    const { event_id } = await enqueue(owner, { merchantId: A });
    for (const seconds of [30, 120, 600, 3600, 21600]) {
      const [c] = await claim(owner);
      expect(await retry(owner, c!)).toBe('retry');
      const wait = await due(event_id);
      expect(wait).toBeGreaterThan(seconds * 0.8 - 5);
      expect(wait).toBeLessThanOrEqual(seconds * 1.2);
      expect(await claim(owner)).toEqual([]);
      await makeDue();
    }
    const [last] = await claim(owner);
    expect(await retry(owner, last!, 'render_failed')).toBe('dead');
    expect(await row(event_id)).toMatchObject({ state: 'dead', error_code: 'render_failed', attempts: 6 });
    expect(await claim(owner)).toEqual([]);
    expect(await retry(owner, last!)).toBe('stale');
  });

  it('an event that kills its worker every time ends dead too', async () => {
    const { event_id } = await enqueue(owner, { merchantId: A });
    for (let i = 0; i < 6; i++) {
      expect(await claim(owner)).toHaveLength(1);
      await owner.query(`UPDATE jobs.outbox_events SET lease_until = now() - interval '1 second'`);
    }
    expect(await claim(owner)).toEqual([]);
    expect(await row(event_id)).toMatchObject({ state: 'dead', error_code: 'attempts_exhausted' });
  });

  it('never hands out a seventh attempt, however many are spent at once', async () => {
    await enqueue(owner, { merchantId: A, subject: 'spent:1', key: 'spent:1' });
    await enqueue(owner, { merchantId: A, subject: 'spent:2', key: 'spent:2' });
    await owner.query(
      `UPDATE jobs.outbox_events SET attempts = 6, claimed_epoch = (SELECT epoch FROM jobs.relay_state),
              lease_token = util.uuid_v7(), lease_until = now() - interval '1 second'`,
    );
    // a batch of one dead-letters one: the other must not be claimed in its place
    expect(await claim(owner, 1)).toEqual([]);
    expect(await claim(owner, 1)).toEqual([]);
    const { rows } = await owner.query(`SELECT state, attempts FROM jobs.outbox_events`);
    expect(rows).toEqual([
      { state: 'dead', attempts: 6 },
      { state: 'dead', attempts: 6 },
    ]);
  });

  it('keeps codes only, never free text', async () => {
    await enqueue(owner, { merchantId: A });
    const [c] = await claim(owner);
    await expectSqlState(retry(owner, c!, 'mail to a@b.test bounced'), SQLSTATE.checkViolation);
  });
});

describe('retention (J-13, J-14)', () => {
  const purge = async (fn: 'purge_terminal' | 'purge_dedupe_keys', batch = 5000) =>
    (await owner.query(`SELECT jobs.${fn}($1) AS n`, [batch])).rows[0].n as number;
  const make = async (key: string) => (await enqueue(owner, { merchantId: A, key, subject: key })).event_id;
  const end = (id: string, state: 'dispatched' | 'dead', days: number) =>
    owner.query(
      `UPDATE jobs.outbox_events SET state = $2, terminal_at = now() - make_interval(days => $3),
              error_code = CASE WHEN $2 = 'dead' THEN 'x_y' END WHERE id = $1`,
      [id, state, days],
    );

  it('removes dispatched events after 30 days and dead ones after 90, never a pending one', async () => {
    await end(await make('old-done'), 'dispatched', 31);
    await end(await make('new-done'), 'dispatched', 29);
    await end(await make('old-dead'), 'dead', 91);
    await end(await make('new-dead'), 'dead', 89);
    await make('pending');
    expect(await purge('purge_terminal', 1)).toBe(1);
    expect(await purge('purge_terminal')).toBe(1);
    const { rows } = await owner.query(`SELECT dedupe_key FROM jobs.outbox_events ORDER BY 1`);
    expect(rows.map((r) => r.dedupe_key)).toEqual(['new-dead', 'new-done', 'pending']);
  });

  it('removes a dedupe key only when it has expired and its event is gone', async () => {
    const gone = await make('expired-gone');
    await make('expired-kept');
    const young = await make('young-gone');
    await owner.query(
      `UPDATE jobs.dedupe_keys SET created_at = now() - interval '500 days', expires_at = now() - interval '1 day'
        WHERE dedupe_key LIKE 'expired%'`,
    );
    await owner.query(`DELETE FROM jobs.outbox_events WHERE id = ANY ($1)`, [[gone, young]]);
    expect(await purge('purge_dedupe_keys')).toBe(1);
    const { rows } = await owner.query(`SELECT dedupe_key FROM jobs.dedupe_keys ORDER BY 1`);
    expect(rows.map((r) => r.dedupe_key)).toEqual(['expired-kept', 'young-gone']);
  });

  it('does nothing while the relay is held, and takes 1 to 5000', async () => {
    await expectSqlState(purge('purge_terminal', 0), SQLSTATE.checkViolation);
    await expectSqlState(purge('purge_dedupe_keys', 5001), SQLSTATE.checkViolation);
    await hold(owner);
    await expectSqlState(purge('purge_terminal'), NOT_RUNNING);
    await expectSqlState(purge('purge_dedupe_keys'), NOT_RUNNING);
  });
});
