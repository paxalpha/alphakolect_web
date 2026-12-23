import { destination } from 'pino';
import { loadRelayConfig, RelayConfigError, type RelayConfig } from './modules/notifications/config.js';
import { runRelayPass } from './modules/notifications/relay.js';
import { RULES } from './modules/notifications/rules.js';
import { sleepUnlessAborted } from './modules/payments/worker-loop.js';
import { createDb } from './platform/db.js';
import { createLogger } from './platform/logger.js';

// The relay's process (P12 plan §20.6, "platform"): apart from the API, the payments worker and the scheduler,
// connecting as alphakolect_platform. It runs with payments disabled. Claims are leases, so several may run.

const ROLE = 'alphakolect_platform';

function refuse(reason: string): never {
  process.stderr.write(`${reason}\nRefusing to start.\n`);
  process.exit(78);
}

function readConfig(): RelayConfig {
  try {
    return loadRelayConfig(process.env);
  } catch (err) {
    if (err instanceof RelayConfigError) refuse(err.message);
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
  refuse(`PLATFORM_DATABASE_URL must connect as ${ROLE}.`);
}

const stopping = new AbortController();
const stop = (signal: NodeJS.Signals) => {
  logger.info({ signal }, 'Relay stopping');
  stopping.abort();
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

logger.info({}, 'Relay running');
while (!stopping.signal.aborted) {
  try {
    await runRelayPass(db, RULES, logger);
  } catch (err) {
    // A held relay ends here: the database refuses the claim (55000), and the next pass asks again.
    logger.error({ err }, 'A relay pass failed');
  }
  await sleepUnlessAborted(config.passMs, stopping.signal);
}
await db.close();
logger.info({}, 'Relay stopped: its database connections are closed');
process.exit(0);
