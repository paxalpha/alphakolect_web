import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { connectAs, expectSqlState } from './support/db.js';
import { resetOutbox } from './support/outbox.js';

// jobs.run_scheduled_task is a CASE with one arm a task, replaced whole by each migration that adds one. A
// replacement written from an older copy drops another's arm and nothing else notices, so the catalog is walked here:
// every task in it, whoever added it, runs through its arm and reaches its own function.

const NO_SUCH_FUNCTION = '42883';

let owner: pg.Client;

beforeAll(async () => {
  owner = await connectAs('migrator');
});
beforeEach(async () => {
  await resetOutbox(owner);
});
afterAll(async () => {
  await owner.end();
});

describe('every task in the catalog', () => {
  it('has a schedule and an arm that runs its own function', async () => {
    const { rows: tasks } = await owner.query<{ task: string; internal_function: string }>(
      `SELECT task, internal_function FROM jobs.task_catalog ORDER BY task`,
    );
    expect(tasks.length).toBeGreaterThan(0);

    for (const { task, internal_function: own } of tasks) {
      // all of it is undone: the lease, what the task did, and the function taken away
      await owner.query('BEGIN');
      try {
        await owner.query(`UPDATE jobs.task_catalog SET enabled = true WHERE task = $1`, [task]);
        const leased = await owner.query<{ lease_token: string }>(
          `UPDATE jobs.schedules SET lease_token = gen_random_uuid(),
                  lease_until = clock_timestamp() + interval '1 minute'
            WHERE task = $1 RETURNING lease_token`,
          [task],
        );
        expect(leased.rows, `${task} has no schedule`).toHaveLength(1);
        const run = () =>
          owner.query(`SELECT * FROM jobs.run_scheduled_task($1, $2, 1)`, [
            task,
            leased.rows[0]!.lease_token,
          ]);

        await owner.query('SAVEPOINT leased');
        expect((await run()).rows, task).toHaveLength(1);
        await owner.query('ROLLBACK TO SAVEPOINT leased');

        // an arm that runs the task's function now fails; one that runs something else, or nothing, does not
        await owner.query(`ALTER FUNCTION ${own} RENAME TO arm_probe_away`);
        await expectSqlState(run(), NO_SUCH_FUNCTION);
      } finally {
        await owner.query('ROLLBACK');
      }
    }
  });
});
