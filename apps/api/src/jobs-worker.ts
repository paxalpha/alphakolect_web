import { destination } from 'pino';
import { JobsConfigError, loadJobsConfig, type JobsConfig } from './modules/jobs/config.js';
import { runDueTasks } from './modules/jobs/scheduler.js';
import { sleepUnlessAborted } from './modules/payments/worker-loop.js';
import { createDb } from './platform/db.js';
import { createLogger } from './platform/logger.js';
import { createSupervisor } from './platform/supervision.js';

// The scheduler's process (P12 plan §20.6, "core jobs"): a third entry point, apart from the API and from the payments
// worker, connecting as alphakolect_core_jobs. It runs with payments disabled; it needs no provider, mail or storage.
// The schedule and its leases are rows, so several may run and a dead one loses nothing.

const ROLE = 'alphakolect_core_jobs';

function refuse(reason: string): never {
  process.stderr.write(`${reason}\nRefusing to start.\n`);
  process.exit(78);
}

function readConfig(): JobsConfig {
  try {
    return loadJobsConfig(process.env);
  } catch (err) {
    if (err instanceof JobsConfigError) refuse(err.message);
    throw err;
  }
}

const config = readConfig();
const logger = createLogger({ logLevel: config.logLevel as 'info' }, destination({ dest: 1, sync: true }));
const db = createDb(config.databaseUrl);

// Least privilege, checked: another role's connection string is refused, whatever it could do.
const [who] = await db.query<{ role: string }>('SELECT current_user AS role');
if (who?.role !== ROLE) {
  await db.close();
  refuse(`CORE_JOBS_DATABASE_URL must connect as ${ROLE}.`);
}

const stopping = new AbortController();
const stop = (signal: NodeJS.Signals) => {
  logger.info({ signal }, 'Scheduler stopping');
  stopping.abort();
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

const supervisor = createSupervisor({ env: process.env, sleep: sleepUnlessAborted });
logger.info({}, 'Scheduler running');
supervisor.ready();
let pass = 0;
while (!stopping.signal.aborted) {
  pass += 1;
  try {
    const tasks = await runDueTasks(db, logger);
    logger.info({ pass, tasks }, 'Scheduler pass completed');
  } catch (err) {
    logger.error({ err, pass }, 'A scheduler pass failed');
  }
  await supervisor.wait(config.passMs, stopping.signal);
}
await db.close();
logger.info({}, 'Scheduler stopped: its database connections are closed');
process.exit(0);
