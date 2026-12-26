import { createHash, randomBytes } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { connectAs, expectSqlState, SQLSTATE } from './support/db.js';
import { claim, clearOutbox, enqueue, resetOutbox, retry } from './support/outbox.js';
import { FIXTURE } from './support/fixtures.js';
import { giveSecondFactor } from './support/second-factor.js';

// Background work that failed must be visible to a person: a scheduled task's failures, the events that died, and the
// two audited reads the platform team has of them.

const TASK = 'jobs.purge_terminal';
const NOT_RUNNING = '55000';

let owner: pg.Client;
let jobs: pg.Client;

const clearSchedules = () =>
  owner.query(`UPDATE jobs.schedules SET next_run_at = now(), lease_until = NULL, lease_token = NULL,
                      last_run_at = NULL, last_result = NULL, last_failure_at = NULL, last_error_code = NULL,
                      consecutive_failures = 0`);
const schedule = async () =>
  (await owner.query(`SELECT * FROM jobs.schedules WHERE task = $1`, [TASK])).rows[0];
/** Push every other task a day away, then claim: the named one is the one held. */
async function hold(): Promise<string> {
  await owner.query(`UPDATE jobs.schedules SET next_run_at = now() + interval '1 day' WHERE task <> $1`, [
    TASK,
  ]);
  return (await jobs.query(`SELECT lease_token FROM jobs.claim_schedule(60)`)).rows[0].lease_token as string;
}
const fail = (token: string, code = 'sql_42883') =>
  jobs.query(`SELECT jobs.record_schedule_failure($1, $2, $3)`, [TASK, token, code]);

beforeAll(async () => {
  [owner, jobs] = await Promise.all([connectAs('migrator'), connectAs('core_jobs')]);
});
beforeEach(async () => {
  await resetOutbox(owner);
  await clearSchedules();
});
afterAll(async () => {
  await clearSchedules();
  await clearOutbox(owner);
  await Promise.all([owner, jobs].map((c) => c.end()));
});

describe('a scheduled task that fails', () => {
  it('is recorded and counted, with its lease and its next run left as they were', async () => {
    await fail(await hold());
    // the lease ends and the task is claimed again
    await owner.query(`UPDATE jobs.schedules SET lease_until = now() - interval '1 second' WHERE task = $1`, [
      TASK,
    ]);
    const token = await hold();
    const claimed = await schedule();
    await fail(token, 'run_failed');
    const after = await schedule();
    expect(after).toMatchObject({ last_error_code: 'run_failed', consecutive_failures: 2 });
    expect(after.last_failure_at).toBeInstanceOf(Date);
    for (const column of ['lease_token', 'lease_until', 'next_run_at', 'last_run_at', 'last_result'])
      expect(after[column], column).toEqual(claimed[column]);
  });

  it('counts once when reported twice for one claim', async () => {
    const token = await hold();
    await fail(token);
    const once = await schedule();
    await fail(token, 'run_failed');
    expect(await schedule()).toEqual(once);
    expect(once).toMatchObject({ consecutive_failures: 1, last_error_code: 'sql_42883' });
  });

  it('keeps its last failure after a success, which ends the run of failures', async () => {
    const token = await hold();
    await fail(token);
    await jobs.query(`SELECT jobs.record_schedule_run($1, $2, '{"outcome": "done"}')`, [TASK, token]);
    expect(await schedule()).toMatchObject({ last_error_code: 'sql_42883', consecutive_failures: 0 });
  });

  it('is recorded only for the holder of the lease, and only as a code', async () => {
    const token = await hold();
    await expectSqlState(fail('00000000-0000-0000-0000-000000000001'), NOT_RUNNING);
    await expectSqlState(fail(token, 'mail to a@b.test bounced'), SQLSTATE.checkViolation);
    expect(await schedule()).toMatchObject({ consecutive_failures: 0, last_failure_at: null });
  });
});

describe('an event that keeps killing its worker', () => {
  const report = async (platform: pg.Client) =>
    (await platform.query(`SELECT * FROM jobs.report_dead_events(100)`)).rows;

  it('is handed to the relay once, and one that failed in the relay is not', async () => {
    const merchantId = FIXTURE.A.merchantId;
    const failed = await enqueue(owner, { merchantId, subject: 'failed', key: 'failed' });
    await owner.query(`UPDATE jobs.outbox_events SET attempts = 5`);
    const [c] = await claim(owner);
    expect(await retry(owner, c!, 'render_failed')).toBe('dead');
    const spent = await enqueue(owner, { merchantId, subject: 'spent', key: 'spent' });
    await owner.query(`UPDATE jobs.outbox_events SET attempts = 6 WHERE id = $1`, [spent.event_id]);
    const platform = await connectAs('platform');
    try {
      expect(await report(platform)).toEqual([]);
      await claim(owner);
      expect(await report(platform)).toEqual([
        { event_id: spent.event_id, event_name: 'harness.tenant_thing', schema_version: 1 },
      ]);
      expect(await report(platform)).toEqual([]);
      expect(spent.event_id).not.toBe(failed.event_id);
    } finally {
      await platform.end();
    }
  });
});

describe('what the platform team reads', () => {
  const ARGON = `$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ$x`;
  const email = (tag: string) => `${tag}-${randomBytes(6).toString('hex')}@example.test`;
  let app: pg.Client;
  let admin: string;
  let without: string;

  const one = async (sql: string, params: unknown[]) => (await owner.query(sql, params)).rows[0];
  const session = async (identityId: string, membershipId: string) =>
    (
      await app.query(
        `SELECT * FROM identity.create_session($1, 'platform', $2, 'full', $3, 3600, 43200, NULL, NULL)`,
        [identityId, membershipId, createHash('sha256').update(randomBytes(32)).digest('hex')],
      )
    ).rows[0].session_id as string;
  const events = async (sessionId: string, limit: number, at: unknown = null, id: unknown = null) =>
    (await app.query(`SELECT * FROM jobs.list_dead_events($1, $2, $3, $4)`, [sessionId, at, id, limit])).rows;
  const tasks = async (sessionId: string) =>
    (await app.query(`SELECT * FROM jobs.list_scheduled_tasks($1)`, [sessionId])).rows;
  const reads = async (action: string) =>
    (await one(`SELECT count(*)::int AS n FROM audit.audit_events WHERE action = $1`, [action])).n as number;
  const dead = async (key: string, daysAgo: number) => {
    const { event_id } = await enqueue(owner, { merchantId: FIXTURE.A.merchantId, subject: key, key });
    await owner.query(
      `UPDATE jobs.outbox_events SET state = 'dead', attempts = 6, error_code = 'render_failed',
              terminal_at = now() - make_interval(days => $2) WHERE id = $1`,
      [event_id, daysAgo],
    );
    return event_id;
  };

  beforeAll(async () => {
    app = await connectAs('app');
    const identity = (await one(`SELECT identity.bootstrap_super_admin($1, true) AS id`, [email('admin')]))
      .id;
    await giveSecondFactor(identity);
    const membership = (
      await one(`SELECT id FROM identity.platform_memberships WHERE identity_id = $1`, [identity])
    ).id;
    admin = await session(identity, membership);
    const support = (
      await one(
        `INSERT INTO identity.identities (email, email_verified_at, password_hash) VALUES ($1, now(), $2) RETURNING id`,
        [email('support'), ARGON],
      )
    ).id;
    const supportMembership = (
      await one(
        `INSERT INTO identity.platform_memberships (identity_id, role) VALUES ($1, 'support') RETURNING id`,
        [support],
      )
    ).id;
    await giveSecondFactor(support);
    without = await session(support, supportMembership);
  });
  afterAll(() => app.end());

  it('dead events, newest first and paged, with no payload, subject or key', async () => {
    const older = await dead('older', 2);
    const newer = await dead('newer', 1);
    await enqueue(owner, { merchantId: FIXTURE.A.merchantId, subject: 'waiting', key: 'waiting' });
    const before = await reads('platform.dead_events_read');
    const first = await events(admin, 1);
    // one row more than the page says that another follows
    expect(first.map((r) => r.id)).toEqual([newer, older]);
    expect(Object.keys(first[0]).sort()).toEqual([
      'attempts',
      'created_at',
      'error_code',
      'event_name',
      'failed_at',
      'id',
      'merchant_id',
      'merchant_name',
      'outcome',
      'schema_version',
    ]);
    expect(first[0]).toMatchObject({
      outcome: 'ok',
      event_name: 'harness.tenant_thing',
      merchant_id: FIXTURE.A.merchantId,
      error_code: 'render_failed',
      attempts: 6,
    });
    expect((await events(admin, 1, first[0].failed_at, first[0].id)).map((r) => r.id)).toEqual([older]);
    expect(await reads('platform.dead_events_read')).toBe(before + 2);
  });

  it('each scheduled task, with its last failure and whether it is overdue', async () => {
    const token = await hold();
    await fail(token);
    await owner.query(`UPDATE jobs.schedules SET next_run_at = now() - interval '1 hour' WHERE task = $1`, [
      TASK,
    ]);
    const before = await reads('platform.scheduled_tasks_read');
    const rows = await tasks(admin);
    expect(rows.find((r) => r.task === TASK)).toMatchObject({
      outcome: 'ok',
      enabled: true,
      last_success_at: null,
      last_error_code: 'sql_42883',
      consecutive_failures: 1,
      overdue: true,
    });
    expect(rows.filter((r) => r.task !== TASK).every((r) => r.overdue === false)).toBe(true);
    expect(await reads('platform.scheduled_tasks_read')).toBe(before + 1);
  });

  it('nothing for platform staff without the permission, and no read recorded', async () => {
    await dead('unseen', 1);
    const before = [await reads('platform.dead_events_read'), await reads('platform.scheduled_tasks_read')];
    for (const rows of [await events(without, 20), await tasks(without)]) {
      expect(rows).toHaveLength(1);
      expect(rows[0].outcome).toBe('forbidden');
    }
    expect([await reads('platform.dead_events_read'), await reads('platform.scheduled_tasks_read')]).toEqual(
      before,
    );
  });
});
