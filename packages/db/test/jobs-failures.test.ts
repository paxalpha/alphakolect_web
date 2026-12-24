import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { connectAs, expectSqlState, SQLSTATE } from './support/db.js';
import { FIXTURE } from './support/fixtures.js';
import { claim, clearOutbox, enqueue, resetOutbox, retry } from './support/outbox.js';
import { claimSchedule, holdSchedule, recordRun, resetSchedules, runTask } from './support/schedules.js';

// How the scheduler and the outbox behave when something goes wrong, for the cases no other jobs suite covers
// (jobs-scheduler, jobs-outbox, jobs-dispatch, jobs-races).

const PURGE = 'jobs.purge_terminal';

let owner: pg.Client;
let jobs: pg.Client;

beforeAll(async () => {
  [owner, jobs] = await Promise.all([connectAs('migrator'), connectAs('core_jobs')]);
});
beforeEach(async () => {
  await resetOutbox(owner);
  await resetSchedules(owner);
});
afterAll(async () => {
  await resetSchedules(owner);
  await clearOutbox(owner);
  await Promise.all([owner, jobs].map((c) => c.end()));
});

describe('after downtime', () => {
  it('a task that missed ten periods runs once, and next waits a full interval from now', async () => {
    await owner.query(`UPDATE jobs.schedules SET next_run_at = now() - interval '10 days' WHERE task = $1`, [
      PURGE,
    ]);
    const s = await holdSchedule(owner, jobs, PURGE);
    expect(s.task).toBe(PURGE);
    expect(await runTask(jobs, s)).toMatchObject({ outcome: 'done' });
    await recordRun(jobs, s, { outcome: 'done', processed: 0 });
    expect(await claimSchedule(jobs)).toBeUndefined();
    const { rows } = await owner.query(
      `SELECT next_run_at BETWEEN now() + interval '23 hours' AND now() + interval '24 hours' AS a_day_away
         FROM jobs.schedules WHERE task = $1`,
      [PURGE],
    );
    expect(rows[0]).toEqual({ a_day_away: true });
  });
});

describe('a task disabled while a scheduler holds it', () => {
  it('is refused when run, and does nothing', async () => {
    await enqueue(owner, { merchantId: FIXTURE.A.merchantId });
    await owner.query(
      `UPDATE jobs.outbox_events SET state = 'dispatched', terminal_at = now() - interval '31 days'`,
    );
    const s = await holdSchedule(owner, jobs, PURGE);
    await owner.query(`UPDATE jobs.task_catalog SET enabled = false WHERE task = $1`, [PURGE]);
    try {
      await expectSqlState(runTask(jobs, s), SQLSTATE.checkViolation);
      expect((await owner.query(`SELECT count(*)::int AS n FROM jobs.outbox_events`)).rows[0].n).toBe(1);
    } finally {
      await owner.query(`UPDATE jobs.task_catalog SET enabled = true WHERE task = $1`, [PURGE]);
    }
  });
});

describe('a failure reported twice', () => {
  const row = async () =>
    (await owner.query(`SELECT state, attempts, due_at, error_code FROM jobs.outbox_events`)).rows[0];

  it('counts once: the second report is stale and changes nothing', async () => {
    await enqueue(owner, { merchantId: FIXTURE.A.merchantId });
    const [c] = await claim(owner);
    expect(await retry(owner, c!, 'render_failed')).toBe('retry');
    const after = await row();
    expect(after).toMatchObject({ state: 'pending', attempts: 1, error_code: 'render_failed' });
    expect(await retry(owner, c!, 'dispatch_failed')).toBe('stale');
    expect(await row()).toEqual(after);
  });
});
