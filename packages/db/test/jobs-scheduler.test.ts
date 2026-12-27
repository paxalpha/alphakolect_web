import { readFileSync } from 'node:fs';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { connectAs, expectSqlState, SQLSTATE } from './support/db.js';
import { FIXTURE } from './support/fixtures.js';
import { claim, clearOutbox, enqueue, hold, resetOutbox } from './support/outbox.js';
import { issuingShippedOff, runEveryTask } from './support/scheduled-tasks.js';

// The scheduler and the relay's hold and release (P12 plan §4.7, §20.5, §20.6). The scheduler connects as
// alphakolect_core_jobs; hold and release are the database owner's.

const A = FIXTURE.A.merchantId;
const NOT_RUNNING = '55000';
const PURGE = 'jobs.purge_terminal';
/** Shipped switched off: the scheduler offers it only once someone turns it on. */
const SHIPPED_OFF = 'support.purge_closed';
const TASKS = [
  'billing.issue_due',
  'billing.queue_notices',
  'billing.restrict_overdue',
  'jobs.purge_dedupe_keys',
  'jobs.purge_reminder_state',
  PURGE,
  'notifications.purge_old',
  'support.close_resolved',
  'support.fan_out_announcements',
  'support.purge_closed',
];

let owner: pg.Client;
let jobs: pg.Client;
let app: pg.Client;
let worker: pg.Client;
let readonly: pg.Client;

beforeAll(async () => {
  [owner, jobs, app, worker, readonly] = await Promise.all([
    connectAs('migrator'),
    connectAs('core_jobs'),
    connectAs('app'),
    connectAs('worker'),
    connectAs('readonly'),
  ]);
});
const resetSchedules = () =>
  owner.query(`UPDATE jobs.schedules SET next_run_at = now(), lease_until = NULL, lease_token = NULL,
                      last_run_at = NULL, last_result = NULL`);
beforeEach(async () => {
  await resetOutbox(owner);
  await resetSchedules();
});
afterAll(async () => {
  await resetSchedules();
  await clearOutbox(owner);
  await Promise.all([owner, jobs, app, worker, readonly].map((c) => c.end()));
});

type Schedule = { task: string; lease_token: string };
const claimSchedule = async (client = jobs, lease = 60) =>
  (await client.query<Schedule>(`SELECT * FROM jobs.claim_schedule($1)`, [lease])).rows[0];
/** Claim until the named task is the one held. */
async function holdSchedule(task: string): Promise<Schedule> {
  await owner.query(`UPDATE jobs.schedules SET next_run_at = now() + interval '1 day' WHERE task <> $1`, [
    task,
  ]);
  return (await claimSchedule())!;
}
const run = async (s: Schedule, batch = 100) =>
  (await jobs.query(`SELECT * FROM jobs.run_scheduled_task($1, $2, $3)`, [s.task, s.lease_token, batch]))
    .rows[0] as { outcome: string; subject_id: string | null; processed: number };
const record = (s: Schedule, result: object) =>
  jobs.query(`SELECT jobs.record_schedule_run($1, $2, $3::jsonb)`, [
    s.task,
    s.lease_token,
    JSON.stringify(result),
  ]);

const oldDispatched = async (n: number) => {
  for (let i = 0; i < n; i++) await enqueue(owner, { merchantId: A, subject: `old:${i}`, key: `old:${i}` });
  await owner.query(
    `UPDATE jobs.outbox_events SET state = 'dispatched', terminal_at = now() - interval '31 days'`,
  );
};

describe('the schedule', () => {
  it('lists exactly the tasks the dispatcher can run', async () => {
    const { rows } = await owner.query(
      `SELECT c.task, s.task IS NOT NULL AS scheduled FROM jobs.task_catalog c
         LEFT JOIN jobs.schedules s USING (task) ORDER BY 1`,
    );
    expect(rows).toEqual(TASKS.map((task) => ({ task, scheduled: true })));
  });

  it('ships with every task on but the restriction and the deletion of closed tickets', async () => {
    const { rows } = await owner.query(`SELECT task FROM jobs.task_catalog WHERE NOT enabled ORDER BY task`);
    expect(rows).toEqual([{ task: 'billing.restrict_overdue' }, { task: SHIPPED_OFF }]);
  });

  it('has an arm in the scheduler for every task in the catalog, on or off', async () => {
    // A migration that replaces the scheduler's function must carry every arm: this fails if one is dropped.
    for (const task of TASKS) {
      const token = '00000000-0000-0000-0000-000000000002';
      await owner.query('BEGIN');
      try {
        await owner.query(`UPDATE jobs.task_catalog SET enabled = true WHERE task = $1`, [task]);
        await owner.query(
          `UPDATE jobs.schedules SET lease_until = now() + interval '1 minute', lease_token = $2 WHERE task = $1`,
          [task, token],
        );
        // the notice sweep has its own entry, as the jobs worker calls it
        const entry = task === 'billing.queue_notices' ? 'jobs.run_notice_task' : 'jobs.run_scheduled_task';
        const { rows } = await owner.query(`SELECT * FROM ${entry}($1, $2, 1)`, [task, token]);
        expect(rows[0]?.outcome, task).not.toBe('stale');
      } finally {
        await owner.query('ROLLBACK');
      }
    }
  });

  it('runs every task it ships on, and none it ships off', async () => {
    const { on, off } = await runEveryTask(owner);
    expect(off).toEqual(['billing.restrict_overdue', SHIPPED_OFF]);
    expect(on).toEqual(TASKS.filter((t) => !off.includes(t)));
    await issuingShippedOff(owner);
  });

  it('gives the notice sweep its own entry, which runs nothing else and needs the lease', async () => {
    const on = (entry: string, task: string, token: string) =>
      jobs.query(`SELECT * FROM ${entry}($1, $2, 1)`, [task, token]);
    const sweep = await holdSchedule('billing.queue_notices');
    await expectSqlState(
      on('jobs.run_scheduled_task', sweep.task, sweep.lease_token),
      SQLSTATE.checkViolation,
    );
    expect(
      (await on('jobs.run_notice_task', sweep.task, '00000000-0000-0000-0000-000000000003')).rows[0],
    ).toMatchObject({ outcome: 'stale', processed: 0 });
    await resetSchedules();
    const purge = await holdSchedule(PURGE);
    await expectSqlState(on('jobs.run_notice_task', PURGE, purge.lease_token), SQLSTATE.checkViolation);
  });

  it('gives each due task to one claimer, and a disabled or waiting one to none', async () => {
    // The restriction ships switched off (review 73.3), so it is one of the disabled ones.
    const off = [PURGE, 'billing.restrict_overdue'];
    await owner.query(`UPDATE jobs.task_catalog SET enabled = false WHERE task = $1`, [PURGE]);
    try {
      const offered = TASKS.filter((t) => !off.includes(t) && t !== SHIPPED_OFF);
      const claimed = [];
      for (let i = 0; i <= offered.length; i++) claimed.push(await claimSchedule());
      expect(
        claimed
          .slice(0, -1)
          .map((c) => c?.task)
          .sort(),
      ).toEqual(offered);
      expect(claimed.at(-1)).toBeUndefined();
    } finally {
      await owner.query(`UPDATE jobs.task_catalog SET enabled = true WHERE task = $1`, [PURGE]);
    }
  });

  it('an expired lease is claimed again and the old token is worth nothing', async () => {
    const first = await holdSchedule(PURGE);
    expect(await claimSchedule()).toBeUndefined();
    await owner.query(`UPDATE jobs.schedules SET lease_until = now() - interval '1 second' WHERE task = $1`, [
      PURGE,
    ]);
    const second = (await claimSchedule())!;
    expect(second.task).toBe(PURGE);
    expect(second.lease_token).not.toBe(first.lease_token);
    expect((await run(first)).outcome).toBe('stale');
    await expectSqlState(record(first, { outcome: 'done', processed: 0 }), NOT_RUNNING);
  });

  it('records counts and codes only, and the next run waits its interval', async () => {
    const s = await holdSchedule(PURGE);
    await expectSqlState(record(s, { outcome: 'done', merchantId: A }), SQLSTATE.checkViolation);
    await record(s, { outcome: 'done', processed: 3 });
    const { rows } = await owner.query(
      `SELECT last_result, lease_token, next_run_at > now() + interval '1 hour' AS later
         FROM jobs.schedules WHERE task = $1`,
      [PURGE],
    );
    expect(rows[0]).toEqual({
      last_result: { outcome: 'done', processed: 3 },
      lease_token: null,
      later: true,
    });
    await expectSqlState(record(s, { outcome: 'done' }), NOT_RUNNING);
  });
});

describe('running a task', () => {
  it('runs again within a minute after reaching its bound, so a backlog drains', async () => {
    const s = await holdSchedule(PURGE);
    await record(s, { outcome: 'bound_reached', processed: 5000 });
    const { rows } = await owner.query(
      `SELECT next_run_at BETWEEN now() + interval '30 seconds' AND now() + interval '61 seconds' AS soon
         FROM jobs.schedules WHERE task = $1`,
      [PURGE],
    );
    expect(rows[0]).toEqual({ soon: true });
  });

  it('purges to its bound and says when it reached it', async () => {
    await oldDispatched(3);
    const s = await holdSchedule(PURGE);
    expect(await run(s, 2)).toEqual({ outcome: 'bound_reached', subject_id: null, processed: 2 });
    expect(await run(s, 2)).toEqual({ outcome: 'done', subject_id: null, processed: 1 });
  });

  it('never exceeds the catalog’s bound, whatever the caller asks', async () => {
    await oldDispatched(2);
    await owner.query(`UPDATE jobs.task_catalog SET max_per_run = 1 WHERE task = $1`, [PURGE]);
    try {
      expect(await run(await holdSchedule(PURGE), 5000)).toMatchObject({
        outcome: 'bound_reached',
        processed: 1,
      });
    } finally {
      await owner.query(`UPDATE jobs.task_catalog SET max_per_run = 5000 WHERE task = $1`, [PURGE]);
    }
  });

  it('purges nothing while the relay is held', async () => {
    await oldDispatched(1);
    const s = await holdSchedule(PURGE);
    await hold(owner);
    expect(await run(s)).toMatchObject({ outcome: 'relay_held', processed: 0 });
    expect((await owner.query(`SELECT count(*)::int AS n FROM jobs.outbox_events`)).rows[0].n).toBe(1);
  });

  it('refuses a task with a row but no arm', async () => {
    await owner.query('BEGIN');
    try {
      await owner.query(
        `INSERT INTO jobs.task_catalog (task, internal_function, kind, max_per_run, owner_module)
         VALUES ('harness.unknown', 'none', 'read', 1, 'harness')`,
      );
      await owner.query(
        `INSERT INTO jobs.schedules (task, every_seconds, lease_until, lease_token)
         VALUES ('harness.unknown', 60, now() + interval '1 minute', '00000000-0000-0000-0000-000000000001')`,
      );
      await expectSqlState(
        owner.query(
          `SELECT * FROM jobs.run_scheduled_task('harness.unknown', '00000000-0000-0000-0000-000000000001')`,
        ),
        SQLSTATE.checkViolation,
      );
    } finally {
      await owner.query('ROLLBACK');
    }
  });

  it('reports the audit purge as due or awaiting its copy, and deletes nothing', async () => {
    const state = async () =>
      (await owner.query(`SELECT * FROM jobs.purge_reminder_state()`)).rows[0] as {
        due: boolean;
        copy_awaited: boolean;
        copy_waiting_days: number;
      };
    await owner.query('BEGIN');
    try {
      expect(await state()).toMatchObject({ copy_awaited: false, copy_waiting_days: 0 });
      await owner.query(`INSERT INTO audit.purge_report_requests (note) VALUES ('monthly')`);
      expect(await state()).toMatchObject({ copy_awaited: true });
      // due exactly in the week from the month's first weekday in Lagos
      const { rows } = await owner.query(
        `WITH d AS (SELECT (now() AT TIME ZONE 'Africa/Lagos')::date AS today),
              f AS (SELECT today, date_trunc('month', today)::date AS first FROM d),
              w AS (SELECT today, first + CASE extract(isodow FROM first) WHEN 6 THEN 2 WHEN 7 THEN 1 ELSE 0 END AS day
                      FROM f)
         SELECT today BETWEEN day AND day + 6 AS due FROM w`,
      );
      expect((await state()).due).toBe(rows[0].due);
    } finally {
      await owner.query('ROLLBACK');
    }
    expect((await run(await holdSchedule('jobs.purge_reminder_state'))).outcome).toMatch(
      /^(nothing|purge_due)$/,
    );
  });
});

describe('hold and release', () => {
  const release = async (epoch: string | number) =>
    (await owner.query(`SELECT jobs.relay_release($1) AS r`, [epoch])).rows[0].r as string;
  const holdRelay = async (reason: string) =>
    (await owner.query(`SELECT jobs.relay_hold($1) AS epoch`, [reason])).rows[0].epoch as string;

  it('a hold stops claims; only a release of the current epoch starts them again', async () => {
    await enqueue(owner, { merchantId: A });
    const first = await holdRelay('restore-1');
    await expectSqlState(claim(owner), NOT_RUNNING);
    const second = await holdRelay('restore-1 again');
    expect(Number(second)).toBe(Number(first) + 1);
    expect(await release(first)).toBe('stale');
    await expectSqlState(claim(owner), NOT_RUNNING);
    expect(await release(second)).toBe('released');
    expect(await release(second)).toBe('released');
    expect(await claim(owner)).toHaveLength(1);
    expect((await owner.query(`SELECT reason FROM jobs.relay_state`)).rows[0].reason).toBe('restore-1 again');
  });

  it('a hold needs a reason', async () => {
    await expectSqlState(holdRelay('  '), SQLSTATE.checkViolation);
  });
});

describe('a database made before the scheduler’s role', () => {
  it('is told to run the role bootstrap again, before anything is created', async () => {
    const migration = readFileSync(
      new URL('../prisma/migrations/20261223020200_jobs_scheduler/migration.sql', import.meta.url),
      'utf8',
    );
    // The role cannot be dropped here (roles belong to the whole cluster), so the migration is run naming one that was
    // never made. It runs on a migrated database: only a check that comes before every statement can answer.
    await owner.query('BEGIN');
    try {
      const error = await expectSqlState(
        owner.query(migration.replaceAll('alphakolect_core_jobs', 'harness_no_such_role')),
        '42704',
      );
      expect(error.message).toContain('harness_no_such_role does not exist');
      expect(error.message).toContain('role bootstrap');
    } finally {
      await owner.query('ROLLBACK');
    }
  });
});

describe('who may call what (§20.6)', () => {
  const ENTRY_POINTS = [
    `SELECT * FROM jobs.claim_schedule(1)`,
    `SELECT * FROM jobs.run_scheduled_task(NULL, NULL)`,
    `SELECT * FROM jobs.run_notice_task(NULL, NULL)`,
    `SELECT jobs.record_schedule_run(NULL, NULL, '{}')`,
  ];
  const FORBIDDEN = [
    `SELECT jobs.relay_hold('x')`,
    `SELECT jobs.relay_release(1)`,
    `SELECT * FROM jobs.purge_reminder_state()`,
    `SELECT jobs.purge_terminal(1)`,
    `SELECT jobs.claim_events(1, 1)`,
    `SELECT * FROM jobs.schedules`,
    `SELECT * FROM jobs.task_catalog`,
    `SELECT * FROM jobs.outbox_events`,
    `SELECT * FROM audit.audit_events`,
    `SELECT * FROM tenancy.merchants`,
  ];

  it('the scheduler’s role reaches its entry points and nothing else', async () => {
    for (const sql of FORBIDDEN) await expectSqlState(jobs.query(sql), SQLSTATE.insufficientPrivilege);
    const { rows } = await owner.query(
      `SELECT n.nspname || '.' || p.proname AS fn FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 'alphakolect_core_jobs'::regrole)
        ORDER BY 1`,
    );
    expect(rows.map((r) => r.fn)).toEqual([
      'jobs.claim_schedule',
      'jobs.record_schedule_failure',
      'jobs.record_schedule_run',
      'jobs.run_notice_task',
      'jobs.run_scheduled_task',
    ]);
  });

  it.each(['app', 'worker', 'readonly'] as const)('%s cannot call the scheduler', async (role) => {
    const client = { app, worker, readonly }[role];
    for (const sql of ENTRY_POINTS) await expectSqlState(client.query(sql), SQLSTATE.insufficientPrivilege);
  });
});
