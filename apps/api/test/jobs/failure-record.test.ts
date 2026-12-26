import { connectionUrl, createTestDatabase, dropTestDatabase, migrateDeploy } from '@alphakolect/db/testing';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runDueTasks } from '../../src/modules/jobs/scheduler.js';
import { createDb, type Db } from '../../src/platform/db.js';

// A pass records a task's failure against the task, not only in the log. A database of its own: the schedule rows are
// shared state.

let database = '';
let db: Db;
let owner: pg.Client;

beforeAll(async () => {
  database = await createTestDatabase();
  migrateDeploy(database);
  db = createDb(connectionUrl('core_jobs', database));
  owner = new pg.Client({ connectionString: connectionUrl('migrator', database) });
  await owner.connect();
  await owner.query(`SELECT jobs.relay_release((SELECT epoch FROM jobs.relay_state))`);
}, 180_000);
afterAll(async () => {
  await db.close();
  await owner.end();
  await dropTestDatabase(database);
});

const quiet = () => {};
const logger = { info: quiet, warn: quiet, error: quiet };
const task = async () =>
  (
    await owner.query(
      `SELECT last_error_code, consecutive_failures, last_run_at, lease_token IS NOT NULL AS leased
         FROM jobs.schedules WHERE task = 'jobs.purge_terminal'`,
    )
  ).rows[0];

describe('a pass with a failing task', () => {
  it('records the failure with the database’s code, and keeps the lease', async () => {
    await owner.query(`ALTER FUNCTION jobs.purge_terminal(integer) RENAME TO purge_terminal_away`);
    try {
      await runDueTasks(db, logger);
      expect(await task()).toEqual({
        last_error_code: 'sql_42883',
        consecutive_failures: 1,
        last_run_at: null,
        leased: true,
      });
    } finally {
      await owner.query(`ALTER FUNCTION jobs.purge_terminal_away(integer) RENAME TO purge_terminal`);
    }
  });
});
