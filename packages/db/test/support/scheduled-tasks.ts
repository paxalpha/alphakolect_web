import type pg from 'pg';
import { expect } from 'vitest';

// Every task in the catalog against the scheduler as the migrations left it, on a fresh database and on an upgraded one.
// The catalog is read, not listed here: a task whose arm a later migration drops, or never adds, fails.

const TOKEN = '00000000-0000-0000-0000-0000000000a1';

export async function runEveryTask(owner: pg.Client): Promise<{ on: string[]; off: string[] }> {
  const { rows } = await owner.query<{ task: string; enabled: boolean }>(
    `SELECT task, enabled FROM jobs.task_catalog ORDER BY task`,
  );
  for (const { task, enabled } of rows) {
    // the notice sweep has its own entry, as the jobs worker calls it
    const entry = task === 'billing.queue_notices' ? 'jobs.run_notice_task' : 'jobs.run_scheduled_task';
    const run = () => owner.query(`SELECT * FROM ${entry}($1, $2, 100)`, [task, TOKEN]);
    await owner.query('BEGIN');
    try {
      await owner.query(
        `UPDATE jobs.schedules SET lease_until = now() + interval '1 minute', lease_token = $2 WHERE task = $1`,
        [task, TOKEN],
      );
      if (!enabled) {
        await owner.query('SAVEPOINT off');
        await expect(run(), task).rejects.toThrow('the task is disabled');
        await owner.query('ROLLBACK TO SAVEPOINT off');
        // its arm is there for the day it is switched on: tried here and undone
        await owner.query(`UPDATE jobs.task_catalog SET enabled = true WHERE task = $1`, [task]);
      }
      expect((await run()).rows[0]?.outcome, task).not.toBe('stale');
    } finally {
      await owner.query('ROLLBACK');
    }
  }
  return {
    on: rows.filter((r) => r.enabled).map((r) => r.task),
    off: rows.filter((r) => !r.enabled).map((r) => r.task),
  };
}

/** The scheduled issuing with its switch as shipped: it runs, and issues nothing. */
export async function issuingShippedOff(owner: pg.Client): Promise<void> {
  const one = async (sql: string) => (await owner.query(sql)).rows[0];
  expect(await one(`SELECT enabled FROM billing.automatic_issuing`)).toEqual({ enabled: false });
  const before = await one(`SELECT count(*)::int AS n FROM billing.invoices`);
  expect(await one(`SELECT billing.issue_due(100) AS n`)).toEqual({ n: 0 });
  expect(await one(`SELECT count(*)::int AS n FROM billing.invoices`)).toEqual(before);
}
