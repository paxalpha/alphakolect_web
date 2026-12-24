import type pg from 'pg';

// The scheduler's three entry points, and the owner's setup around them, for jobs-failures.test.ts. The schedule rows
// are shared state: a suite that uses these resets them.

export const resetSchedules = (owner: pg.Client) =>
  owner.query(`UPDATE jobs.schedules SET next_run_at = now(), lease_until = NULL, lease_token = NULL,
                      last_run_at = NULL, last_result = NULL`);

export type Schedule = { task: string; lease_token: string };

export const claimSchedule = async (scheduler: pg.Client) =>
  (await scheduler.query<Schedule>(`SELECT * FROM jobs.claim_schedule(60)`)).rows[0];

/** Push every other task a day away, then claim: the named one is the one held. */
export async function holdSchedule(owner: pg.Client, scheduler: pg.Client, task: string): Promise<Schedule> {
  await owner.query(`UPDATE jobs.schedules SET next_run_at = now() + interval '1 day' WHERE task <> $1`, [
    task,
  ]);
  return (await claimSchedule(scheduler))!;
}

export const runTask = async (scheduler: pg.Client, s: Schedule) =>
  (await scheduler.query(`SELECT * FROM jobs.run_scheduled_task($1, $2)`, [s.task, s.lease_token]))
    .rows[0] as { outcome: string; processed: number };

export const recordRun = (scheduler: pg.Client, s: Schedule, result: object) =>
  scheduler.query(`SELECT jobs.record_schedule_run($1, $2, $3::jsonb)`, [
    s.task,
    s.lease_token,
    JSON.stringify(result),
  ]);
