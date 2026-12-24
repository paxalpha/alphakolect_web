import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { connectAs, expectSqlState, SQLSTATE } from './support/db.js';
import { claim, clearOutbox, enqueue, resetOutbox, retry } from './support/outbox.js';
import { FIXTURE } from './support/fixtures.js';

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
    const token = await hold();
    const claimed = await schedule();
    await fail(token);
    await fail(token, 'run_failed');
    const after = await schedule();
    expect(after).toMatchObject({ last_error_code: 'run_failed', consecutive_failures: 2 });
    expect(after.last_failure_at).toBeInstanceOf(Date);
    for (const column of ['lease_token', 'lease_until', 'next_run_at', 'last_run_at', 'last_result'])
      expect(after[column], column).toEqual(claimed[column]);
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
