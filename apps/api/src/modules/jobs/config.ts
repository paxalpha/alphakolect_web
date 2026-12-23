import { z } from 'zod';

// The scheduler's own configuration (P12 plan §20.6 item 4): its database, and nothing else. It does not read the API's
// configuration, and it refuses to start when it is handed a credential it has no business holding — another database
// role's, a payment provider's key, or anything of mail or storage.

const schema = z.object({
  CORE_JOBS_DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  JOBS_PASS_SECONDS: z.coerce.number().int().min(1).max(3600).default(60),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
});

const FORBIDDEN =
  /^(MAIL_|SMTP_|STORAGE_|PAYSTACK_|TRANSACTPAY_|DATABASE_|WORKER_DATABASE_|AUTH_|MFA_|PLATFORM_)/;

export type JobsConfig = { databaseUrl: string; passMs: number; logLevel: string };

export class JobsConfigError extends Error {}

/** The names, never the values, are reported. */
export function loadJobsConfig(env: Record<string, string | undefined>): JobsConfig {
  const held = Object.keys(env)
    .filter((name) => FORBIDDEN.test(name) && env[name])
    .sort();
  if (held.length > 0) {
    throw new JobsConfigError(`The scheduler must not be given ${held.join(', ')}.`);
  }
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const names = [...new Set(parsed.error.issues.map((issue) => issue.path.join('.')))];
    throw new JobsConfigError(`Invalid or missing: ${names.join(', ')}.`);
  }
  return {
    databaseUrl: parsed.data.CORE_JOBS_DATABASE_URL,
    passMs: parsed.data.JOBS_PASS_SECONDS * 1000,
    logLevel: parsed.data.LOG_LEVEL,
  };
}
