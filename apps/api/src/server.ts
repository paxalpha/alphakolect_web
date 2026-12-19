import { destination } from 'pino';
import { createPaymentProvider } from './integrations/payments/index.js';
import { PaystackProvider } from './integrations/payments/paystack-provider.js';
import { AccessTokens } from './modules/identity/access-tokens.js';
import { IdentityRepository } from './modules/identity/repository.js';
import { assertApiConfig, ConfigError, loadConfig, type Config } from './platform/config.js';
import { createDb } from './platform/db.js';
import { createApp } from './platform/http/app.js';
import { createLogger } from './platform/logger.js';
import { SmtpEmailSender } from './platform/smtp-email-sender.js';

function readConfig(): Config {
  try {
    const config = loadConfig();
    assertApiConfig(config);
    return config;
  } catch (err) {
    if (err instanceof ConfigError) {
      // The logger depends on configuration, so report directly. Messages never contain values.
      process.stderr.write(`${err.message}\nRefusing to start. See apps/api/.env.example.\n`);
      process.exit(1);
    }
    throw err;
  }
}

const config = readConfig();
// Synchronous stdout, as in the worker (F-11): shutdown ends with process.exit, and an asynchronous destination can write the last
// request's line before 'Shutting down', still in flight.
const logger = createLogger(config, destination({ dest: 1, sync: true }));
const db = createDb(config.databaseUrl);
const email = new SmtpEmailSender(config.email.smtpUrl, config.email.from);
const sandboxProvider = config.testCheckout
  ? new PaystackProvider({
      secretKey: config.testCheckout.secretKey,
      preferredBank: 'test-bank',
      walletEmailDomain: config.testCheckout.email.split('@')[1]!,
    })
  : undefined;
const app = createApp({
  logger,
  db,
  email,
  webAppUrl: config.webAppUrl,
  paymentProvider: createPaymentProvider(config),
  testCheckout:
    config.testCheckout && sandboxProvider
      ? {
          email: config.testCheckout.email,
          provider: sandboxProvider,
        }
      : undefined,
  testRefundProvider: config.testRefundsEnabled ? sandboxProvider : undefined,
  mfaEncryption: {
    current: config.auth.mfaEncryptionKey,
    previous: config.auth.previousMfaEncryptionKey,
  },
  cookieDomain: config.cookieDomain,
  trustProxy: config.trustProxy,
  auth: {
    accessTokens: await AccessTokens.create(config.auth),
    identity: new IdentityRepository(db),
    webOrigins: config.webOrigins,
  },
});

const listening = () => {
  logger.info(
    { port: config.port, host: config.host ?? 'all interfaces', env: config.nodeEnv },
    'API listening',
  );
};
const server = config.host
  ? app.listen(config.port, config.host, listening)
  : app.listen(config.port, listening);

function shutdown(signal: NodeJS.Signals): void {
  logger.info({ signal }, 'Shutting down');
  server.close((err) => {
    void db.close();
    email.close();
    if (err) {
      logger.error({ err }, 'Error during shutdown');
      process.exit(1);
    }
    process.exit(0);
  });
  // Do not hang forever on open keep-alive connections.
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
