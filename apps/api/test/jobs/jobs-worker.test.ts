import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { connectionUrl, createTestDatabase, dropTestDatabase, migrateDeploy } from '@alphakolect/db/testing';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadJobsConfig } from '../../src/modules/jobs/config.js';
import { runDueTasks } from '../../src/modules/jobs/scheduler.js';
import { createDb, type Db } from '../../src/platform/db.js';

// The scheduler (P12 plan §4.7, §20.6): its configuration, one pass against the real schema as its own role, and the
// process itself. A database of its own: the schedule rows are shared state.

const apiDir = fileURLToPath(new URL('../..', import.meta.url));
const posix = process.platform !== 'win32';

let database = '';
let db: Db;
let owner: pg.Client;
const children: ChildProcessWithoutNullStreams[] = [];

beforeAll(async () => {
  database = await createTestDatabase();
  migrateDeploy(database);
  db = createDb(connectionUrl('core_jobs', database));
  owner = new pg.Client({ connectionString: connectionUrl('migrator', database) });
  await owner.connect();
}, 180_000);

afterAll(async () => {
  for (const child of children) if (child.exitCode === null) child.kill('SIGKILL');
  await db.close();
  await owner.end();
  await dropTestDatabase(database);
});

type Line = { level: 'info' | 'warn' | 'error'; msg: string; obj: Record<string, unknown> };
function recorder() {
  const lines: Line[] = [];
  const at = (level: Line['level']) => (obj: object, msg: string) =>
    lines.push({ level, msg, obj: obj as Record<string, unknown> });
  return { lines, logger: { info: at('info'), warn: at('warn'), error: at('error') } };
}
const makeDue = () =>
  owner.query(`UPDATE jobs.schedules SET next_run_at = now(), lease_until = NULL, lease_token = NULL`);
const recordedRuns = async () =>
  (
    await owner.query<{ task: string; outcome: string | null }>(
      `SELECT task, last_result ->> 'outcome' AS outcome FROM jobs.schedules ORDER BY task`,
    )
  ).rows;

describe('the configuration', () => {
  const url = 'postgresql://alphakolect_core_jobs:x@127.0.0.1:5432/a';

  it('needs its own database and nothing else', () => {
    expect(loadJobsConfig({ CORE_JOBS_DATABASE_URL: url, PATH: '/usr/bin' })).toEqual({
      databaseUrl: url,
      passMs: 60_000,
      logLevel: 'info',
    });
    expect(() => loadJobsConfig({})).toThrow('CORE_JOBS_DATABASE_URL');
  });

  it.each([
    'DATABASE_URL',
    'DATABASE_MIGRATOR_URL',
    'WORKER_DATABASE_URL',
    'PAYSTACK_SECRET_KEY',
    'TRANSACTPAY_SECRET_KEY',
    'MAIL_FROM',
    'SMTP_URL',
    'STORAGE_SECRET',
    'AUTH_SIGNING_JWK',
    'MFA_ENCRYPTION_KEY',
  ])('refuses to hold %s, and never repeats its value', (name) => {
    const load = () => loadJobsConfig({ CORE_JOBS_DATABASE_URL: url, [name]: 'do-not-print' });
    expect(load).toThrow(name);
    expect(load).not.toThrow('do-not-print');
  });
});

describe('a pass', () => {
  it('runs every due task once, records each, and then has nothing to do', async () => {
    await makeDue();
    const { lines, logger } = recorder();
    expect(await runDueTasks(db, logger)).toBe(8);
    expect(lines.filter((l) => l.level === 'error')).toEqual([]);
    // the relay starts held, so the two outbox purges and the announcements' telling say so and write nothing; the
    // tickets' close does not wait on it, and their deletion ships switched off. The issuing run is due like any task:
    // its switch is inside it, and off it issues nothing (below)
    expect(await recordedRuns()).toEqual([
      { task: 'billing.issue_due', outcome: 'done' },
      { task: 'billing.queue_notices', outcome: 'done' },
      // shipped switched off (review 73.3): never claimed
      { task: 'billing.restrict_overdue', outcome: null },
      { task: 'jobs.purge_dedupe_keys', outcome: 'relay_held' },
      { task: 'jobs.purge_reminder_state', outcome: expect.stringMatching(/^(nothing|purge_due)$/) },
      { task: 'jobs.purge_terminal', outcome: 'relay_held' },
      { task: 'notifications.purge_old', outcome: 'done' },
      { task: 'support.close_resolved', outcome: 'done' },
      { task: 'support.fan_out_announcements', outcome: 'relay_held' },
      { task: 'support.purge_closed', outcome: null },
    ]);
    expect(await runDueTasks(db, logger)).toBe(0);
  });

  it('runs the ticket deletion once it is switched on, the relay still held', async () => {
    const purge = (on: boolean) =>
      owner.query(`UPDATE jobs.task_catalog SET enabled = $1 WHERE task = 'support.purge_closed'`, [on]);
    await purge(true);
    try {
      await makeDue();
      const { logger } = recorder();
      expect(await runDueTasks(db, logger)).toBe(9);
      expect(await recordedRuns()).toContainEqual({ task: 'support.purge_closed', outcome: 'done' });
    } finally {
      await purge(false);
    }
  });

  it('purges once the relay is released', async () => {
    await owner.query(`SELECT jobs.relay_release((SELECT epoch FROM jobs.relay_state))`);
    await makeDue();
    const { logger } = recorder();
    await runDueTasks(db, logger);
    expect(await recordedRuns()).toContainEqual({ task: 'jobs.purge_terminal', outcome: 'done' });
  });

  it('a failing task is logged, recorded as nothing, and does not stop the others', async () => {
    await makeDue();
    await owner.query(`ALTER FUNCTION jobs.purge_terminal(integer) RENAME TO purge_terminal_away`);
    try {
      await owner.query(`UPDATE jobs.schedules SET last_result = NULL`);
      const { lines, logger } = recorder();
      expect(await runDueTasks(db, logger)).toBe(7);
      expect(lines.filter((l) => l.level === 'error').map((l) => l.obj.task)).toEqual([
        'jobs.purge_terminal',
      ]);
      expect(await recordedRuns()).toContainEqual({ task: 'jobs.purge_terminal', outcome: null });
    } finally {
      await owner.query(`ALTER FUNCTION jobs.purge_terminal_away(integer) RENAME TO purge_terminal`);
    }
  });

  it('runs the issuing task while issuing is off, and it decides nothing until switched on', async () => {
    const {
      rows: [made],
    } = await owner.query<{ merchant_id: string }>(
      `SELECT merchant_id FROM identity.signup_merchant_owner($1, $2, $3)`,
      ['issuing-worker@example.test', '$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHQ$x', 'Due For Billing'],
    );
    const merchant = made!.merchant_id;
    await owner.query(
      `INSERT INTO billing.subscriptions (merchant_id, status, trial_ends_on, anchor_day, next_invoice_on)
       VALUES ($1, 'active', '2026-01-01', 1, '2026-02-01')`,
      [merchant],
    );
    const decided = async () =>
      (
        await owner.query(
          `SELECT (SELECT count(*) FROM billing.invoices WHERE merchant_id = $1)::int AS invoices,
                  (SELECT count(*) FROM billing.periods WHERE merchant_id = $1)::int AS dates,
                  (SELECT next_invoice_on::text FROM billing.subscriptions WHERE merchant_id = $1) AS next_on`,
          [merchant],
        )
      ).rows[0] as { invoices: number; dates: number; next_on: string };
    const switched = (on: boolean) => owner.query(`UPDATE billing.automatic_issuing SET enabled = $1`, [on]);

    await makeDue();
    await runDueTasks(db, recorder().logger);
    expect(await recordedRuns()).toContainEqual({ task: 'billing.issue_due', outcome: 'done' });
    expect(await decided()).toEqual({ invoices: 0, dates: 0, next_on: '2026-02-01' });

    // the same business is one the run would bill, or record as unbilled: switched off is why it did neither
    await switched(true);
    try {
      await makeDue();
      await runDueTasks(db, recorder().logger);
    } finally {
      await switched(false);
    }
    const after = await decided();
    expect(after.invoices + after.dates).toBeGreaterThan(0);
    expect(after.next_on > '2026-02-01').toBe(true);
  });
});

describe('a task that does one item a run', () => {
  /** The three entry points, answering each run with the next of the outcomes. */
  const answering = (task: string, outcomes: string[]) => {
    const recorded: unknown[] = [];
    let claimed = false;
    let runs = 0;
    const fake = {
      query: async (sql: string, params: unknown[]) => {
        if (sql.includes('claim_schedule')) {
          if (claimed) return [];
          claimed = true;
          return [{ task, lease_token: 'token' }];
        }
        if (sql.includes(task === 'billing.queue_notices' ? 'run_notice_task' : 'run_scheduled_task')) {
          const outcome = outcomes[runs++]!;
          return [{ outcome, processed: outcome === 'bound_reached' ? 1 : 0 }];
        }
        recorded.push(JSON.parse(params[2] as string));
        return [];
      },
    } as unknown as Db;
    return { fake, recorded, runs: () => runs };
  };

  it('is run again until it says there is no more, and recorded once with the total', async () => {
    const t = answering('billing.queue_notices', ['bound_reached', 'bound_reached', 'done']);
    await runDueTasks(t.fake, recorder().logger);
    expect(t.runs()).toBe(3);
    expect(t.recorded).toEqual([{ outcome: 'done', processed: 2 }]);
  });

  it('any other task is run once', async () => {
    const t = answering('billing.restrict_overdue', ['bound_reached']);
    await runDueTasks(t.fake, recorder().logger);
    expect(t.runs()).toBe(1);
  });
});

function environment(url: string) {
  return {
    PATH: process.env.PATH ?? '',
    HOME: process.env.HOME ?? '',
    SystemRoot: process.env.SystemRoot ?? '',
    CORE_JOBS_DATABASE_URL: url,
    JOBS_PASS_SECONDS: '1',
  };
}
const ARGS = ['--conditions=@alphakolect/source', '--import', 'tsx', 'src/jobs-worker.ts'];

describe('the process', () => {
  it('refuses another role’s connection, with 78', () => {
    const result = spawnSync(process.execPath, ARGS, {
      cwd: apiDir,
      env: environment(connectionUrl('app', database)),
      encoding: 'utf8',
      timeout: 60_000,
    });
    expect(result.status).toBe(78);
    expect(result.stderr).toContain('must connect as alphakolect_core_jobs');
  }, 90_000);

  it.skipIf(!posix)(
    'runs passes with payments disabled, and ends cleanly on SIGTERM',
    async () => {
      const child = spawn(process.execPath, ARGS, {
        cwd: apiDir,
        env: environment(connectionUrl('core_jobs', database)),
      });
      children.push(child);
      let out = '';
      child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString('utf8')));
      const exit = new Promise<number | null>((resolve) => child.on('exit', resolve));
      const deadline = Date.now() + 60_000;
      while ((out.match(/Scheduler pass completed/g)?.length ?? 0) < 3) {
        if (Date.now() > deadline) throw new Error(`no third pass: ${out.slice(-500)}`);
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      child.kill('SIGTERM');
      expect(await exit).toBe(0);
      expect(out).toContain('its database connections are closed');
    },
    90_000,
  );
});
