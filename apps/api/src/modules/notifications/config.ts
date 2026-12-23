import { z } from 'zod';

// The relay's own configuration (P12 plan §20.6 item 4): its database, and nothing else in this slice. It refuses to
// start when handed another database role's connection, a payment provider's key, or a secret of the API's. Mail and
// storage settings belong to it from the email slice on; until then it refuses those too.

const schema = z.object({
  PLATFORM_DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  RELAY_PASS_SECONDS: z.coerce.number().int().min(1).max(3600).default(5),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
});

const FORBIDDEN =
  /^(MAIL_|SMTP_|STORAGE_|PAYSTACK_|TRANSACTPAY_|DATABASE_|WORKER_DATABASE_|CORE_JOBS_|AUTH_|MFA_)/;

export type RelayConfig = { databaseUrl: string; passMs: number; logLevel: string };

export class RelayConfigError extends Error {}

/** The names, never the values, are reported. */
export function loadRelayConfig(env: Record<string, string | undefined>): RelayConfig {
  const held = Object.keys(env)
    .filter((name) => FORBIDDEN.test(name) && env[name])
    .sort();
  if (held.length > 0) {
    throw new RelayConfigError(`The relay must not be given ${held.join(', ')}.`);
  }
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const names = [...new Set(parsed.error.issues.map((issue) => issue.path.join('.')))];
    throw new RelayConfigError(`Invalid or missing: ${names.join(', ')}.`);
  }
  return {
    databaseUrl: parsed.data.PLATFORM_DATABASE_URL,
    passMs: parsed.data.RELAY_PASS_SECONDS * 1000,
    logLevel: parsed.data.LOG_LEVEL,
  };
}
