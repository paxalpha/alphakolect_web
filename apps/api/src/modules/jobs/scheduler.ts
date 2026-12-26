import type { Db } from '../../platform/db.js';

// One pass of the scheduler (P12 plan §4.7, §20.5): claim each due task, run it, record the outcome. The database owns
// what a task does, its bound and its lease; this only calls the entry points. A task that fails keeps its lease, so it
// is claimed again when the lease ends; the failure is recorded against it as a code, for the platform screen.

export type SchedulerLogger = {
  info: (obj: object, msg: string) => void;
  warn: (obj: object, msg: string) => void;
  error: (obj: object, msg: string) => void;
};

const LEASE_SECONDS = 300;
/** More than the tasks there are: a pass always ends. */
const MAX_TASKS = 20;
/** The catalog's own bound applies when it is smaller. */
const BATCH = 5000;

const RUN = 'SELECT outcome, processed FROM jobs.run_scheduled_task($1, $2, $3)';
// The notice sweep adds outbox events, which the lock order keeps apart from tasks that write notices themselves.
const RUN_NOTICES = 'SELECT outcome, processed FROM jobs.run_notice_task($1, $2, $3)';
const OWN_ENTRY: Readonly<Record<string, string>> = { 'billing.queue_notices': RUN_NOTICES };

/** Tasks that do one item a run: run again while they say there is more, up to the bound. */
const ONE_AT_A_TIME = new Set(['billing.queue_notices']);
const DRAIN_LIMIT = 500;

/** Outcomes a person has to act on (the audit purge is an operator command, never run here). */
const NEEDS_ATTENTION = new Set(['purge_due', 'copy_awaited', 'copy_waiting', 'relay_held']);

/** The database's own code when it gave one, never its message, which can quote a row. */
function errorCode(err: unknown): string {
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? `sql_${code.toLowerCase()}` : 'run_failed';
}

/** Returns how many tasks were run and recorded. */
export async function runDueTasks(db: Db, logger: SchedulerLogger): Promise<number> {
  let recorded = 0;
  for (let i = 0; i < MAX_TASKS; i++) {
    const [claim] = await db.query<{ task: string; lease_token: string }>(
      'SELECT task, lease_token FROM jobs.claim_schedule($1)',
      [LEASE_SECONDS],
    );
    if (!claim) break;
    const { task, lease_token: token } = claim;
    try {
      // Each run is a transaction of its own.
      const runOnce = async () => {
        const [run] = await db.query<{ outcome: string; processed: number }>(OWN_ENTRY[task] ?? RUN, [
          task,
          token,
          BATCH,
        ]);
        return run!;
      };
      let { outcome, processed } = await runOnce();
      for (let n = 1; ONE_AT_A_TIME.has(task) && outcome === 'bound_reached' && n < DRAIN_LIMIT; n++) {
        const next = await runOnce();
        outcome = next.outcome;
        processed += next.processed;
      }
      if (outcome === 'stale') {
        logger.warn({ task }, 'A scheduled task lost its lease');
        continue;
      }
      await db.query('SELECT jobs.record_schedule_run($1, $2, $3::jsonb)', [
        task,
        token,
        JSON.stringify({ outcome, processed }),
      ]);
      recorded += 1;
      const line = { task, outcome, processed };
      if (NEEDS_ATTENTION.has(outcome)) logger.warn(line, 'A scheduled task needs attention');
      else logger.info(line, 'Scheduled task completed');
    } catch (err) {
      logger.error({ err, task }, 'A scheduled task failed');
      try {
        await db.query('SELECT jobs.record_schedule_failure($1, $2, $3)', [task, token, errorCode(err)]);
      } catch (err) {
        logger.error({ err, task }, 'A scheduled task’s failure could not be recorded');
      }
    }
  }
  return recorded;
}
