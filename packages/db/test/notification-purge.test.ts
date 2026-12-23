import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { connectAs, expectSqlState, SQLSTATE } from './support/db.js';

// The notices' retention (P12 plan D11, owner-confirmed): 90 days after read, 180 days unread. Run by the scheduler.

const TASK = 'notifications.purge_old';
let owner: pg.Client;
let jobs: pg.Client;
let app: pg.Client;
let identity = '';

beforeAll(async () => {
  [owner, jobs, app] = await Promise.all([connectAs('migrator'), connectAs('core_jobs'), connectAs('app')]);
  identity = (
    await owner.query(
      `INSERT INTO identity.identities (email, email_verified_at) VALUES ($1, now()) RETURNING id`,
      [`purge-${randomBytes(6).toString('hex')}@example.test`],
    )
  ).rows[0].id as string;
});
beforeEach(() => owner.query(`TRUNCATE notifications.notifications`));
afterAll(async () => {
  await owner.query(`TRUNCATE notifications.notifications`);
  await owner.query(`UPDATE jobs.schedules SET next_run_at = now(), lease_until = NULL, lease_token = NULL,
                            last_run_at = NULL, last_result = NULL`);
  await Promise.all([owner, jobs, app].map((c) => c.end()));
});

/** A notice created `created` ago and, unless null, read `read` ago. */
const plant = (title: string, created: string, read: string | null) =>
  owner.query(
    `INSERT INTO notifications.notifications (identity_id, audience, event_id, rule_id, type, title, body, created_at, read_at)
     VALUES ($1, 'platform', util.uuid_v7(), 'r', 't', $2, 'b', now() - $3::interval, now() - $4::interval)`,
    [identity, title, created, read],
  );
const left = async () =>
  (await owner.query(`SELECT title FROM notifications.notifications ORDER BY title`)).rows.map(
    (r) => r.title,
  );
const purge = async (batch = 5000) =>
  (await owner.query(`SELECT notifications.purge_old($1) AS n`, [batch])).rows[0].n as number;

describe('notices past retention', () => {
  it('are removed 90 days after they were read, however old they were then, and not before', async () => {
    await plant('read-just-inside', '300 days', '89 days 23 hours');
    await plant('read-just-past', '100 days', '90 days 1 hour');
    expect(await purge()).toBe(1);
    expect(await left()).toEqual(['read-just-inside']);
  });

  it('are removed 180 days after they were made when never read, and not before', async () => {
    await plant('unread-just-inside', '179 days 23 hours', null);
    await plant('unread-just-past', '180 days 1 hour', null);
    expect(await purge()).toBe(1);
    expect(await left()).toEqual(['unread-just-inside']);
  });

  it('go at most a batch at a time, 1 to 5000', async () => {
    await plant('a', '200 days', null);
    await plant('b', '200 days', null);
    await expectSqlState(purge(0), SQLSTATE.checkViolation);
    await expectSqlState(purge(5001), SQLSTATE.checkViolation);
    expect(await purge(1)).toBe(1);
    expect(await purge(1)).toBe(1);
  });

  it('are removed by the scheduler’s task, and by no other role directly', async () => {
    await plant('old', '200 days', null);
    await plant('new', '1 day', null);
    await owner.query(`UPDATE jobs.schedules SET next_run_at = now() + interval '1 day' WHERE task <> $1`, [
      TASK,
    ]);
    await owner.query(
      `UPDATE jobs.schedules SET next_run_at = now(), lease_until = NULL, lease_token = NULL WHERE task = $1`,
      [TASK],
    );
    const {
      rows: [claimed],
    } = await jobs.query(`SELECT * FROM jobs.claim_schedule(60)`);
    expect(claimed.task).toBe(TASK);
    const {
      rows: [run],
    } = await jobs.query(`SELECT * FROM jobs.run_scheduled_task($1, $2, 100)`, [TASK, claimed.lease_token]);
    expect(run).toEqual({ outcome: 'done', subject_id: null, processed: 1 });
    expect(await left()).toEqual(['new']);
    for (const client of [jobs, app]) {
      await expectSqlState(client.query(`SELECT notifications.purge_old(1)`), SQLSTATE.insufficientPrivilege);
    }
  });
});
