import { BlockList, isIP } from 'node:net';
import { z } from 'zod';

// All configuration comes from the environment and is validated at startup (TARGET_ARCHITECTURE §22).
// Missing or invalid required values => refuse to boot. There are no secret defaults.

const postgresUrl = z.url({
  protocol: /^postgres(ql)?$/,
  error: 'must be a postgres:// or postgresql:// URL',
});

/** An Ed25519 private key as a JWK with a key id (ADR-14 D6). Given as single-line JSON in the environment. */
const Ed25519PrivateJwk = z.object({
  kty: z.literal('OKP'),
  crv: z.literal('Ed25519'),
  d: z.string().min(1),
  x: z.string().min(1),
  kid: z.string().min(1).max(64),
});
export type Ed25519PrivateJwk = z.infer<typeof Ed25519PrivateJwk>;

const jsonJwk = z
  .string()
  .transform((value, ctx) => {
    try {
      return JSON.parse(value) as unknown;
    } catch {
      ctx.addIssue({ code: 'custom', message: 'must be a JSON Ed25519 private JWK with a kid' });
      return z.NEVER;
    }
  })
  .pipe(Ed25519PrivateJwk);

/** "<kid>:<base64 of exactly 32 random bytes>" — an AES-256 key for MFA secrets at rest (ADR-14 D8). */
const encryptionKey = z.string().transform((value, ctx) => {
  const match = /^([A-Za-z0-9._-]{1,64}):([A-Za-z0-9+/=_-]+)$/.exec(value);
  const key = match ? Buffer.from(match[2]!, 'base64') : undefined;
  if (!match || !key || key.length !== 32) {
    ctx.addIssue({ code: 'custom', message: 'must be "<kid>:<base64 of 32 bytes>"' });
    return z.NEVER;
  }
  return { kid: match[1]!, key };
});

/** Comma-separated web origins (scheme://host[:port]) allowed to make cookie-authenticated state changes. */
const originList = z
  .string()
  .default('')
  .transform((value, ctx) => {
    const origins = value
      .split(',')
      .map((o) => o.trim())
      .filter(Boolean);
    for (const origin of origins) {
      let parsed: URL | undefined;
      try {
        parsed = new URL(origin);
      } catch {
        parsed = undefined;
      }
      if (!parsed || parsed.origin !== origin) {
        ctx.addIssue({
          code: 'custom',
          message: 'must be comma-separated origins like https://app.example.com',
        });
        return z.NEVER;
      }
    }
    return new Set(origins) as ReadonlySet<string>;
  });

/**
 * Reverse proxies whose X-Forwarded-For is believed (rate-limit keys, audit IPs). Only proxies named by address
 * are trusted: "loopback" (a proxy on this host, e.g. nginx) and/or explicit IPs or CIDR subnets. Hop counts are
 * deliberately not accepted — they trust whoever connects, so a client reaching the listener directly could
 * forge its IP. "false" trusts nobody (the client IP is the TCP peer).
 */
export type TrustedProxies = false | readonly string[];

const proxyEntry = (entry: string): boolean => {
  if (entry === 'loopback') return true;
  const [address, prefix, extra] = entry.split('/');
  const family = isIP(address ?? '');
  if (!family || extra !== undefined) return false;
  if (prefix === undefined) return true;
  const bits = Number(prefix);
  return /^\d+$/.test(prefix) && bits >= 0 && bits <= (family === 4 ? 32 : 128);
};

const trustedProxies = z
  .string()
  .default('loopback')
  .transform((value, ctx): TrustedProxies => {
    if (value.trim() === 'false') return false;
    const entries = value
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean);
    if (entries.length === 0 || !entries.every(proxyEntry)) {
      ctx.addIssue({
        code: 'custom',
        message: 'must be "false", or a comma-separated list of "loopback", IP addresses and CIDR subnets',
      });
      return z.NEVER;
    }
    return Object.freeze(entries);
  });

/** Labels of letters, digits and inner hyphens, at least two of them: the shape of a domain, before its ending is judged. */
const WALLET_EMAIL_DOMAIN_FORM = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
/** Endings reserved for tests, documentation and private networks (RFC 2606, 6761, 6762): no payer or provider treats them as mail. */
const RESERVED_TOP_LEVEL_DOMAINS = new Set([
  'test',
  'invalid',
  'example',
  'localhost',
  'local',
  'internal',
  'lan',
  'home',
  'corp',
  'onion',
  'arpa',
]);
/** A domain that has a real ending. One that is not shaped like a domain passes here: the form check reports it, once. */
function hasRealTopLevelDomain(domain: string): boolean {
  if (!WALLET_EMAIL_DOMAIN_FORM.test(domain)) return true;
  const ending = domain.slice(domain.lastIndexOf('.') + 1);
  return /^[a-z]{2,}$/.test(ending) && !RESERVED_TOP_LEVEL_DOMAINS.has(ending);
}

const LOOPBACK = new BlockList();
LOOPBACK.addSubnet('127.0.0.0', 8, 'ipv4');
LOOPBACK.addAddress('::1', 'ipv6');
const isLoopback = (host: string): boolean => {
  if (host === 'localhost') return true;
  const family = isIP(host);
  return family !== 0 && LOOPBACK.check(host, family === 4 ? 'ipv4' : 'ipv6');
};

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  // The address the API listens on. Production requires a loopback address; elsewhere unset means every interface.
  HOST: z
    .string()
    .refine((v) => v === 'localhost' || isIP(v) !== 0, 'must be an IP address or "localhost"')
    .optional(),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  // Required now so every environment is wired to its own database before P1 lands.
  DATABASE_URL: postgresUrl,
  // The worker's own connection, as alphakolect_worker (P9-R1). Only the worker reads it, and refuses to start without.
  WORKER_DATABASE_URL: postgresUrl.optional(),
  // Access-token signing (ADR-14 D6): the current key signs; the previous one (if set) still verifies.
  AUTH_SIGNING_JWK: jsonJwk,
  AUTH_SIGNING_JWK_PREVIOUS: jsonJwk.optional(),
  AUTH_ISSUER: z.string().min(1).default('alphakolect-api'),
  // MFA secret encryption at rest (ADR-14 D8); the previous key (if set) still decrypts.
  MFA_ENCRYPTION_KEY: encryptionKey,
  MFA_ENCRYPTION_KEY_PREVIOUS: encryptionKey.optional(),
  // CSRF defence (ADR-14 D7): empty means no origin may make cookie-authenticated state changes.
  WEB_ORIGINS: originList,
  // Cookie Domain for the web session cookies (production: .alphakolect.com); unset = host-only (D7).
  COOKIE_DOMAIN: z
    .string()
    .regex(/^\.?[a-z0-9-]+(\.[a-z0-9-]+)+$/, 'must be a domain such as .alphakolect.com')
    .optional(),
  // Reverse proxies trusted for the client IP (rate limits, audit): by address only. Default: a proxy on this host.
  TRUST_PROXY: trustedProxies,
  // Outgoing email (ADR-14 D1). May contain credentials; never logged. Default (not in production): local Mailpit.
  SMTP_URL: z.url({ protocol: /^smtps?$/, error: 'must be an smtp:// or smtps:// URL' }).optional(),
  MAIL_FROM: z.string().min(3).max(200).optional(),
  // The web app that serves the links in emails (verify email, reset password). Default (not in production): local.
  WEB_APP_URL: z
    .url({ protocol: /^https?$/, error: 'must be an http(s):// URL' })
    .refine((v) => new URL(v).pathname === '/' && !new URL(v).search && !new URL(v).hash, {
      message: 'must be an origin such as https://app.alphakolect.com, without a path',
    })
    .optional(),
  // Payments (P9). The provider the worker and the webhook use; Paystack's settings are required when it is Paystack. The
  // fake is refused in production. A test key (sk_test_) is the only kind outside production, and a live key (sk_live_) the
  // only kind in it: a developer's machine can never move real money.
  // How often the worker runs its passes and reconciles, in seconds. The defaults are for running; a test sets them small.
  WORKER_PASS_SECONDS: z.coerce.number().int().min(1).max(3600).default(30),
  WORKER_RECONCILE_SECONDS: z.coerce.number().int().min(1).max(86_400).default(900),
  // 'disabled' is payments switched off: no provider exists, every payment route answers unavailable, and the worker does
  // not start.
  PAYMENT_PROVIDER: z.enum(['fake', 'paystack', 'disabled']).default('fake'),
  PAYSTACK_TEST_CHECKOUT_KEY: z
    .string()
    .regex(/^sk_test_[A-Za-z0-9]{8,}$/, 'must be a Paystack test secret key (sk_test_…)')
    .optional(),
  PAYSTACK_TEST_CHECKOUT_EMAIL: z.email().optional(),
  PAYSTACK_TEST_REFUNDS_ENABLED: z.enum(['true', 'false']).default('false'),
  PAYSTACK_SECRET_KEY: z
    .string()
    .regex(/^sk_(test|live)_[A-Za-z0-9]{8,}$/, 'must be a Paystack secret key (sk_test_… or sk_live_…)')
    .optional(),
  PAYSTACK_WEBHOOK_SIGNING_SECRET: z
    .string()
    .regex(/^whsec_[A-Za-z0-9_-]{8,}$/, 'must be a Paystack signing secret (whsec_…)')
    .optional(),
  PAYSTACK_PREFERRED_BANK: z
    .string()
    .regex(/^[a-z0-9-]{2,40}$/, 'must be a bank slug such as test-bank')
    .optional(),
  // Both off unless said: wallets wait for Paystack's customer requirements to be met (plan §16.4 condition 3), and payouts
  // for their fees to be in the books (§16.5 P9-22; refused in production).
  PAYSTACK_WALLET_CREATION: z.enum(['on', 'off']).default('off'),
  PAYSTACK_PAYOUTS: z.enum(['on', 'off']).default('off'),
  PAYSTACK_WALLET_EMAIL_DOMAIN: z
    .string()
    .regex(WALLET_EMAIL_DOMAIN_FORM, 'must be a domain name in lower case, such as wallets.example.com')
    .refine(hasRealTopLevelDomain, {
      error:
        'must end in a real top-level domain: Paystack refuses the email of a customer on .test, .invalid, .example, .localhost, .local and the like',
    })
    .optional(),
});

/** Settings that have a convenient local default but must be set explicitly in production. */
const LOCAL_DEFAULTS = {
  SMTP_URL: 'smtp://127.0.0.1:1025',
  MAIL_FROM: 'AlphaKolect <no-reply@alphakolect.local>',
  WEB_APP_URL: 'http://localhost:3000',
} as const;

const EnvSchemaWithProductionRules = EnvSchema.superRefine((e, ctx) => {
  if (
    e.PAYSTACK_TEST_REFUNDS_ENABLED === 'true' &&
    (!e.PAYSTACK_TEST_CHECKOUT_KEY || !e.PAYSTACK_TEST_CHECKOUT_EMAIL)
  )
    ctx.addIssue({
      code: 'custom',
      path: ['PAYSTACK_TEST_REFUNDS_ENABLED'],
      message: 'requires the local Paystack test checkout key and sandbox email',
    });
  if (e.PAYSTACK_TEST_CHECKOUT_KEY !== undefined || e.PAYSTACK_TEST_CHECKOUT_EMAIL !== undefined) {
    if (e.NODE_ENV === 'production' || e.PAYMENT_PROVIDER !== 'disabled' || !e.HOST || !isLoopback(e.HOST))
      ctx.addIssue({
        code: 'custom',
        path: ['PAYSTACK_TEST_CHECKOUT_KEY'],
        message: 'requires a non-production API bound to loopback with PAYMENT_PROVIDER=disabled',
      });
    if (!e.PAYSTACK_TEST_CHECKOUT_KEY || !e.PAYSTACK_TEST_CHECKOUT_EMAIL)
      ctx.addIssue({
        code: 'custom',
        path: ['PAYSTACK_TEST_CHECKOUT_EMAIL'],
        message: 'the test checkout key and sandbox email must be configured together',
      });
  }
  if (e.PAYMENT_PROVIDER === 'paystack') {
    for (const name of [
      'PAYSTACK_SECRET_KEY',
      'PAYSTACK_PREFERRED_BANK',
      'PAYSTACK_WALLET_EMAIL_DOMAIN',
    ] as const) {
      if (e[name] === undefined)
        ctx.addIssue({
          code: 'custom',
          path: [name],
          message: 'is required when PAYMENT_PROVIDER is paystack',
        });
    }
    if (e.NODE_ENV === 'production' && e.PAYSTACK_PAYOUTS === 'on')
      ctx.addIssue({
        code: 'custom',
        path: ['PAYSTACK_PAYOUTS'],
        message: 'must be off in production: payout fees and stamp duty are not in the books yet',
      });
    const key = e.PAYSTACK_SECRET_KEY;
    if (key !== undefined && key.startsWith('sk_live_') !== (e.NODE_ENV === 'production'))
      ctx.addIssue({
        code: 'custom',
        path: ['PAYSTACK_SECRET_KEY'],
        message:
          e.NODE_ENV === 'production'
            ? 'must be a live key (sk_live_…) in production'
            : 'must be a test key (sk_test_…) outside production',
      });
  }
  if (e.NODE_ENV !== 'production') return;
  if (e.PAYMENT_PROVIDER === 'fake')
    ctx.addIssue({
      code: 'custom',
      path: ['PAYMENT_PROVIDER'],
      message: 'must be paystack or disabled in production',
    });
  for (const name of Object.keys(LOCAL_DEFAULTS) as Array<keyof typeof LOCAL_DEFAULTS>) {
    if (e[name] === undefined)
      ctx.addIssue({ code: 'custom', path: [name], message: 'is required in production' });
  }
  // R1-15: fail closed. Only a proxy on this host reaches a production API, whatever starts it.
  if (e.HOST === undefined || !isLoopback(e.HOST))
    ctx.addIssue({
      code: 'custom',
      path: ['HOST'],
      message: 'must be a loopback address (127.0.0.0/8, ::1 or localhost) in production',
    });
});

export type Config = Readonly<{
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  /** The address to listen on; undefined (never in production) listens on every interface. */
  host: string | undefined;
  logLevel: z.infer<typeof EnvSchema>['LOG_LEVEL'];
  databaseUrl: string;
  workerDatabaseUrl: string | undefined;
  /** The worker's rhythm (P9 §3.7), in milliseconds. */
  worker: Readonly<{ passMs: number; reconcileMs: number }>;
  webOrigins: ReadonlySet<string>;
  cookieDomain: string | undefined;
  trustProxy: TrustedProxies;
  email: Readonly<{ smtpUrl: string; from: string }>;
  /** Origin of the web app, for links in emails. */
  webAppUrl: string;
  testCheckout?: Readonly<{ secretKey: string; email: string }>;
  testRefundsEnabled?: true;
  payments: Readonly<{
    provider: 'fake' | 'paystack' | 'disabled';
    paystack?: Readonly<{
      secretKey: string;
      webhookSigningSecret?: string;
      preferredBank: string;
      walletEmailDomain: string;
      walletsEnabled: boolean;
      payoutsEnabled: boolean;
    }>;
  }>;
  auth: Readonly<{
    issuer: string;
    signingKey: Ed25519PrivateJwk;
    previousSigningKey?: Ed25519PrivateJwk;
    mfaEncryptionKey: Readonly<{ kid: string; key: Buffer }>;
    previousMfaEncryptionKey?: Readonly<{ kid: string; key: Buffer }>;
  }>;
}>;

export class ConfigError extends Error {
  constructor(readonly problems: readonly string[]) {
    super(`Invalid configuration:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    this.name = 'ConfigError';
  }
}

/**
 * The API process's own check (the re-check's ruling 4): in production it refuses to start if it was given the worker's
 * connection, which must reach the worker's runtime alone. Not part of loadConfig, which the worker shares.
 */
export function assertApiConfig(config: Config): void {
  if (config.nodeEnv === 'production' && config.workerDatabaseUrl !== undefined)
    throw new ConfigError([
      'WORKER_DATABASE_URL must not be set for the API in production: it belongs to the worker’s runtime alone',
    ]);
}

/**
 * Parse and validate configuration. Error messages name the variable and the rule
 * but never include the supplied value, so secrets cannot leak into logs.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = EnvSchemaWithProductionRules.safeParse(env);
  if (!result.success) {
    const problems = result.error.issues.map((issue) => {
      const name = issue.path.join('.') || '(root)';
      // Environment values are always strings, so a type error means the variable is missing.
      const reason = issue.code === 'invalid_type' ? 'is required' : issue.message;
      return `${name} ${reason}`;
    });
    throw new ConfigError(problems);
  }

  const e = result.data;
  return Object.freeze({
    nodeEnv: e.NODE_ENV,
    port: e.PORT,
    host: e.HOST,
    logLevel: e.LOG_LEVEL,
    databaseUrl: e.DATABASE_URL,
    workerDatabaseUrl: e.WORKER_DATABASE_URL,
    worker: Object.freeze({
      passMs: e.WORKER_PASS_SECONDS * 1000,
      reconcileMs: e.WORKER_RECONCILE_SECONDS * 1000,
    }),
    webOrigins: e.WEB_ORIGINS,
    cookieDomain: e.COOKIE_DOMAIN,
    trustProxy: e.TRUST_PROXY,
    email: Object.freeze({
      smtpUrl: e.SMTP_URL ?? LOCAL_DEFAULTS.SMTP_URL,
      from: e.MAIL_FROM ?? LOCAL_DEFAULTS.MAIL_FROM,
    }),
    webAppUrl: new URL(e.WEB_APP_URL ?? LOCAL_DEFAULTS.WEB_APP_URL).origin,
    ...(e.PAYSTACK_TEST_REFUNDS_ENABLED === 'true' ? { testRefundsEnabled: true as const } : {}),
    ...(e.PAYSTACK_TEST_CHECKOUT_KEY && e.PAYSTACK_TEST_CHECKOUT_EMAIL
      ? { testCheckout: { secretKey: e.PAYSTACK_TEST_CHECKOUT_KEY, email: e.PAYSTACK_TEST_CHECKOUT_EMAIL } }
      : {}),
    payments: Object.freeze({
      provider: e.PAYMENT_PROVIDER,
      ...(e.PAYMENT_PROVIDER === 'paystack'
        ? {
            paystack: Object.freeze({
              secretKey: e.PAYSTACK_SECRET_KEY!,
              ...(e.PAYSTACK_WEBHOOK_SIGNING_SECRET
                ? { webhookSigningSecret: e.PAYSTACK_WEBHOOK_SIGNING_SECRET }
                : {}),
              preferredBank: e.PAYSTACK_PREFERRED_BANK!,
              walletEmailDomain: e.PAYSTACK_WALLET_EMAIL_DOMAIN!,
              walletsEnabled: e.PAYSTACK_WALLET_CREATION === 'on',
              payoutsEnabled: e.PAYSTACK_PAYOUTS === 'on',
            }),
          }
        : {}),
    }),
    auth: Object.freeze({
      issuer: e.AUTH_ISSUER,
      signingKey: e.AUTH_SIGNING_JWK,
      ...(e.AUTH_SIGNING_JWK_PREVIOUS ? { previousSigningKey: e.AUTH_SIGNING_JWK_PREVIOUS } : {}),
      mfaEncryptionKey: e.MFA_ENCRYPTION_KEY,
      ...(e.MFA_ENCRYPTION_KEY_PREVIOUS ? { previousMfaEncryptionKey: e.MFA_ENCRYPTION_KEY_PREVIOUS } : {}),
    }),
  });
}
