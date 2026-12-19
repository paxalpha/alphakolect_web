import { destination } from 'pino';
import { createPaymentProvider } from './integrations/payments/index.js';
import { PaystackProvider } from './integrations/payments/paystack-provider.js';
import { runWorkerLoop } from './modules/payments/worker-loop.js';
import { PaymentsWorker } from './modules/payments/worker-tasks.js';
import { TestRefundWorker } from './modules/payments/test-refund-worker.js';
import { ConfigError, loadConfig, type Config } from './platform/config.js';
import { createDb } from './platform/db.js';
import { createLogger } from './platform/logger.js';

// The background worker (P9 §3.7; TA-11): a second entry point of the API, connecting as its own role,
// alphakolect_worker (P9-R1). The work is kept in the domain's own rows, claimed with a lease (P9-1, P9-R3), so several
// workers can run and a dead one loses nothing.

function readConfig(): Config {
  try {
    return loadConfig();
  } catch (err) {
    if (err instanceof ConfigError) {
      process.stderr.write(`${err.message}\nRefusing to start. See apps/api/.env.example.\n`);
      process.exit(1);
    }
    throw err;
  }
}

const config = readConfig();
// Synchronous stdout (F-11): the worker calls process.exit right after its last line; an asynchronous destination can write that
// line before an earlier one still in flight.
const logger = createLogger(config, destination({ dest: 1, sync: true }));
if (!config.workerDatabaseUrl) {
  process.stderr.write('WORKER_DATABASE_URL is required.\nRefusing to start. See apps/api/.env.example.\n');
  process.exit(1);
}
const provider = createPaymentProvider(config);
const testRefunds = config.testRefundsEnabled ? config.testCheckout : undefined;
if (!provider && !testRefunds) {
  // Fail closed, and say so: a worker with payments disabled has nothing it may do, so it does not run at all. It ends
  // with 78 (EX_CONFIG: the configuration says not to run), apart from a failure's 1, so a supervisor can be told not to
  // restart it (systemd: RestartPreventExitStatus=78).
  process.stderr.write(
    'PAYMENT_PROVIDER is disabled: the payments worker has nothing to do.\nRefusing to start.\n',
  );
  process.exit(78);
}
const db = createDb(config.workerDatabaseUrl);
const worker = provider
  ? new PaymentsWorker({ db, provider, logger })
  : new TestRefundWorker(
      db,
      new PaystackProvider({
        secretKey: testRefunds!.secretKey,
        preferredBank: 'test-bank',
        walletEmailDomain: testRefunds!.email.split('@')[1]!,
      }),
    );

const stopping = new AbortController();
const stop = (signal: NodeJS.Signals) => {
  logger.info({ signal }, 'Worker stopping');
  stopping.abort();
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

logger.info({ provider: provider?.name ?? 'paystack-sandbox-refunds' }, 'Worker running');
await runWorkerLoop({
  worker,
  logger,
  passMs: config.worker.passMs,
  reconcileMs: config.worker.reconcileMs,
  signal: stopping.signal,
});
await db.close();
logger.info({}, 'Worker stopped: its database connections are closed');
process.exit(0);
