import { randomBytes } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { assertApiConfig, ConfigError, loadConfig } from '../src/platform/config.js';
import { newSigningJwk } from './support/keys.js';

// Made-up keys of the right shape, for the configuration's rules.
const TEST_KEY = 'sk_test_0123456789abcdef'; // gitleaks:allow
const LIVE_KEY = 'sk_live_0123456789abcdef'; // gitleaks:allow
const SIGNING_SECRET = 'whsec_0123456789abcdef'; // gitleaks:allow

// Test fixtures only; not real credentials.
const DATABASE_URL = 'postgresql://user:s3cret-value@127.0.0.1:5436/alphakolect'; // gitleaks:allow
let valid: Record<string, string>;

beforeAll(async () => {
  valid = {
    DATABASE_URL,
    AUTH_SIGNING_JWK: JSON.stringify(await newSigningJwk('test-key')),
    MFA_ENCRYPTION_KEY: `mfa-1:${randomBytes(32).toString('base64')}`,
  };
});

const problemsOf = (env: Record<string, string | undefined>) => {
  try {
    loadConfig(env);
  } catch (err) {
    expect(err).toBeInstanceOf(ConfigError);
    return { problems: (err as ConfigError).problems, message: (err as Error).message };
  }
  throw new Error('expected loadConfig to throw');
};

describe('loadConfig', () => {
  const production = () => ({
    ...valid,
    NODE_ENV: 'production',
    HOST: '127.0.0.1',
    SMTP_URL: 'smtp://127.0.0.1:1025',
    MAIL_FROM: 'AlphaKolect <no-reply@example.test>',
    WEB_APP_URL: 'https://app.example.test',
  });

  it('payments can be switched off in production, with no provider keys; the fake stays refused', () => {
    const off = loadConfig({ ...production(), PAYMENT_PROVIDER: 'disabled' });
    expect(off.payments).toEqual({ provider: 'disabled' });
    expect(problemsOf({ ...production(), PAYMENT_PROVIDER: 'fake' }).problems).toEqual([
      'PAYMENT_PROVIDER must be paystack or disabled in production',
    ]);
    // Nothing is assumed: leaving the setting out is still the fake, and still refused.
    expect(problemsOf(production()).problems).toEqual([
      'PAYMENT_PROVIDER must be paystack or disabled in production',
    ]);
  });

  it('allows hosted checkout only in a loopback sandbox with the normal payment provider disabled', () => {
    const sandbox = {
      ...valid,
      HOST: '127.0.0.1',
      PAYMENT_PROVIDER: 'disabled',
      PAYSTACK_TEST_CHECKOUT_KEY: TEST_KEY,
      PAYSTACK_TEST_CHECKOUT_EMAIL: 'checkout@example.test',
    };
    expect(loadConfig(sandbox).testCheckout).toEqual({ secretKey: TEST_KEY, email: 'checkout@example.test' });
    for (const override of [
      { ...production(), NODE_ENV: 'production' },
      { HOST: '0.0.0.0' },
      { HOST: undefined },
      { PAYMENT_PROVIDER: 'fake' },
      { PAYSTACK_TEST_CHECKOUT_KEY: LIVE_KEY },
      { PAYSTACK_TEST_CHECKOUT_KEY: undefined },
      { PAYSTACK_TEST_CHECKOUT_EMAIL: undefined },
    ]) {
      const { problems, message } = problemsOf({ ...sandbox, ...override });
      expect(problems.some((problem) => problem.startsWith('PAYSTACK_TEST_CHECKOUT_'))).toBe(true);
      expect(message).not.toContain(TEST_KEY);
      expect(message).not.toContain(LIVE_KEY);
    }
    expect(loadConfig({ ...production(), PAYMENT_PROVIDER: 'disabled' }).testCheckout).toBeUndefined();
  });

  it('enables sandbox refunds only with explicit opt-in and a valid test checkout configuration', () => {
    const sandbox = {
      ...valid,
      HOST: '127.0.0.1',
      PAYMENT_PROVIDER: 'disabled',
      PAYSTACK_TEST_CHECKOUT_KEY: TEST_KEY,
      PAYSTACK_TEST_CHECKOUT_EMAIL: 'checkout@example.test',
    };
    expect(loadConfig(sandbox).testRefundsEnabled).toBeUndefined();
    const enabled = { ...sandbox, PAYSTACK_TEST_REFUNDS_ENABLED: 'true' };
    expect(loadConfig(enabled).testRefundsEnabled).toBe(true);
    expect(problemsOf({ ...enabled, PAYSTACK_TEST_CHECKOUT_KEY: undefined }).problems).toContain(
      'PAYSTACK_TEST_REFUNDS_ENABLED requires the local Paystack test checkout key and sandbox email',
    );
    for (const override of [{ NODE_ENV: 'production' }, { HOST: '0.0.0.0' }, { PAYMENT_PROVIDER: 'fake' }])
      expect(
        problemsOf({ ...enabled, ...override }).problems.some((p) =>
          p.startsWith('PAYSTACK_TEST_CHECKOUT_KEY'),
        ),
      ).toBe(true);
  });

  it('listens on every interface unless HOST names an address; a name that is no address is refused', () => {
    expect(loadConfig(valid).host).toBeUndefined();
    for (const host of ['127.0.0.1', '::1', '0.0.0.0', 'localhost'])
      expect(loadConfig({ ...valid, HOST: host }).host).toBe(host);
    for (const host of ['', 'example.test', '127.0.0.1:4000', 'http://127.0.0.1']) {
      const { problems, message } = problemsOf({ ...valid, HOST: host });
      expect(problems).toEqual(['HOST must be an IP address or "localhost"']);
      if (host) expect(message).not.toContain(host);
    }
  });

  it('R1-15: production refuses to load unless HOST is a loopback address, so nothing listens on every interface', () => {
    const off = () => ({ ...production(), PAYMENT_PROVIDER: 'disabled' });
    const refusal = 'HOST must be a loopback address (127.0.0.0/8, ::1 or localhost) in production';
    for (const host of [undefined, '0.0.0.0', '::', '10.0.0.5', '128.0.0.1', 'fd00::1']) {
      const { problems, message } = problemsOf({ ...off(), HOST: host });
      expect(problems, String(host)).toEqual([refusal]);
      if (host && host !== '::') expect(message).not.toContain(host);
    }
    for (const host of ['127.0.0.1', '127.200.3.4', '::1', 'localhost'])
      expect(loadConfig({ ...off(), HOST: host }).host).toBe(host);
  });

  it('applies safe defaults for non-secret settings', () => {
    const config = loadConfig(valid);
    expect(config).toMatchObject({ nodeEnv: 'development', port: 4000, logLevel: 'info' });
    expect(config.auth.issuer).toBe('alphakolect-api');
    expect(config.auth.signingKey.kid).toBe('test-key');
    expect(config.auth.previousSigningKey).toBeUndefined();
    expect(config.auth.mfaEncryptionKey.kid).toBe('mfa-1');
    expect(config.auth.mfaEncryptionKey.key).toHaveLength(32);
    expect(Object.isFrozen(config)).toBe(true);
  });

  it('refuses to load without its required secrets', () => {
    expect(problemsOf({}).problems).toEqual([
      'DATABASE_URL is required',
      'AUTH_SIGNING_JWK is required',
      'MFA_ENCRYPTION_KEY is required',
    ]);
  });

  it('rejects a non-postgres DATABASE_URL without echoing the value', () => {
    const secretish = 'mysql://root:do-not-print-me@db/app'; // gitleaks:allow
    const { message } = problemsOf({ ...valid, DATABASE_URL: secretish });
    expect(message).toContain('DATABASE_URL');
    expect(message).not.toContain('do-not-print-me');
  });

  it.each([
    ['not JSON', 'do-not-print-this-key-material'],
    ['an RSA key', JSON.stringify({ kty: 'RSA', n: 'do-not-print-this-key-material', e: 'AQAB', kid: 'x' })],
    [
      'an Ed25519 key without a kid',
      JSON.stringify({ kty: 'OKP', crv: 'Ed25519', d: 'do-not-print-this-key-material', x: 'y' }),
    ],
  ])('rejects AUTH_SIGNING_JWK that is %s, without echoing it', (_label, value) => {
    const { problems, message } = problemsOf({ ...valid, AUTH_SIGNING_JWK: value });
    expect(problems.every((p) => p.startsWith('AUTH_SIGNING_JWK'))).toBe(true);
    expect(message).not.toContain('do-not-print-this-key-material');
  });

  it.each([
    ['without a kid', 'do-not-print-this-key-material'],
    ['with a 16-byte key', `k:${Buffer.from('do-not-print-me!').toString('base64')}`],
  ])('rejects MFA_ENCRYPTION_KEY %s, without echoing it', (_label, value) => {
    const { problems, message } = problemsOf({ ...valid, MFA_ENCRYPTION_KEY: value });
    expect(problems).toEqual(['MFA_ENCRYPTION_KEY must be "<kid>:<base64 of 32 bytes>"']);
    expect(message).not.toContain('do-not-print');
  });

  it('reports every invalid variable at once', () => {
    const names = problemsOf({ PORT: '70000', LOG_LEVEL: 'loud', NODE_ENV: 'staging' })
      .problems.map((p) => p.split(' ')[0])
      .sort();
    expect(names).toEqual([
      'AUTH_SIGNING_JWK',
      'DATABASE_URL',
      'LOG_LEVEL',
      'MFA_ENCRYPTION_KEY',
      'NODE_ENV',
      'PORT',
    ]);
  });

  it('defaults email to local Mailpit and links to a local web app outside production', () => {
    const config = loadConfig(valid);
    expect(config.email.smtpUrl).toBe('smtp://127.0.0.1:1025');
    expect(config.email.from).toMatch(/@/);
    expect(config.webAppUrl).toBe('http://localhost:3000');
  });

  it('P9: Paystack’s settings are required with Paystack; production refuses the fake', () => {
    expect(problemsOf({ ...valid, PAYMENT_PROVIDER: 'paystack' }).problems).toEqual([
      'PAYSTACK_SECRET_KEY is required when PAYMENT_PROVIDER is paystack',
      'PAYSTACK_PREFERRED_BANK is required when PAYMENT_PROVIDER is paystack',
      'PAYSTACK_WALLET_EMAIL_DOMAIN is required when PAYMENT_PROVIDER is paystack',
    ]);
    const live = {
      ...valid,
      NODE_ENV: 'production',
      HOST: '127.0.0.1',
      SMTP_URL: 'smtp://mail.example.test:25',
      MAIL_FROM: 'AlphaKolect <no-reply@example.test>',
      WEB_APP_URL: 'https://app.example.test',
    };
    expect(problemsOf(live).problems).toEqual([
      'PAYMENT_PROVIDER must be paystack or disabled in production',
    ]);
    const config = loadConfig({
      ...live,
      PAYMENT_PROVIDER: 'paystack',
      PAYSTACK_SECRET_KEY: LIVE_KEY,
      PAYSTACK_WEBHOOK_SIGNING_SECRET: SIGNING_SECRET,
      PAYSTACK_PREFERRED_BANK: 'wema-bank',
      PAYSTACK_WALLET_EMAIL_DOMAIN: 'wallets.example.com',
    });
    expect(config.payments.provider).toBe('paystack');
    expect(config.payments.paystack).toMatchObject({
      preferredBank: 'wema-bank',
      webhookSigningSecret: SIGNING_SECRET,
      // Off unless said (P9-22, P9-23).
      walletsEnabled: false,
      payoutsEnabled: false,
    });
  });

  it('P9 rev 8: the wallet email domain is a real domain: no reserved ending, no bad shape, and its value is never echoed', () => {
    const base = {
      ...valid,
      PAYMENT_PROVIDER: 'paystack',
      PAYSTACK_SECRET_KEY: TEST_KEY,
      PAYSTACK_PREFERRED_BANK: 'test-bank',
    };
    const domain = (value: string) => problemsOf({ ...base, PAYSTACK_WALLET_EMAIL_DOMAIN: value });
    for (const ok of ['wallets.example.com', 'wallets.paxalphaltd.com', 'a-b.c-d.co.uk', 'x1.io'])
      expect(
        loadConfig({ ...base, PAYSTACK_WALLET_EMAIL_DOMAIN: ok }).payments.paystack?.walletEmailDomain,
      ).toBe(ok);
    // Reserved endings: Paystack refused one (HTTP 400, "email" must be a valid email).
    for (const reserved of [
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
    ]) {
      const { problems, message } = domain(`wallets.${reserved}`);
      expect(problems, reserved).toHaveLength(1);
      expect(problems[0]).toMatch(/^PAYSTACK_WALLET_EMAIL_DOMAIN must end in a real top-level domain/);
      expect(message).not.toContain(`wallets.${reserved}`);
    }
    // Not shaped like a domain, or an ending that is not a name: one problem each.
    for (const bad of [
      'no-dot',
      '',
      ' wallets.example.com',
      'wallets.example.com ',
      'wallets.example.com.',
      '.example.com',
      'wallets..example.com',
      'Wallets.Example.com',
      'wallets.-example.com',
      'wallets.example-.com',
      'wallets.example.c',
      'wallets.example.123',
      'wallets.exa mple.com',
      'user@example.com',
      'https://example.com',
      'example.com/path',
    ]) {
      const { problems, message } = domain(bad);
      expect(problems, JSON.stringify(bad)).toHaveLength(1);
      expect(problems[0]).toMatch(/^PAYSTACK_WALLET_EMAIL_DOMAIN must /);
      expect(message).not.toContain('Wallets.Example'); // a value is not echoed
    }
    // Missing: asked for once, with the setting's name.
    expect(problemsOf({ ...base }).problems).toEqual([
      'PAYSTACK_WALLET_EMAIL_DOMAIN is required when PAYMENT_PROVIDER is paystack',
    ]);
  });

  it('P9 rev 8: the worker’s rhythm defaults to 30 seconds and 15 minutes, and is a whole number of seconds in range', () => {
    expect(loadConfig(valid).worker).toEqual({ passMs: 30_000, reconcileMs: 900_000 });
    expect(loadConfig({ ...valid, WORKER_PASS_SECONDS: '2', WORKER_RECONCILE_SECONDS: '60' }).worker).toEqual(
      {
        passMs: 2_000,
        reconcileMs: 60_000,
      },
    );
    for (const bad of ['0', '-1', '1.5', 'soon', '3601', '']) {
      expect(problemsOf({ ...valid, WORKER_PASS_SECONDS: bad }).problems, bad).toHaveLength(1);
    }
    expect(problemsOf({ ...valid, WORKER_RECONCILE_SECONDS: '86401' }).problems).toHaveLength(1);
  });

  it('P9 rev 8: wallet creation and payouts are off unless said; payouts cannot be on in production', () => {
    const paystack = {
      ...valid,
      PAYMENT_PROVIDER: 'paystack',
      PAYSTACK_SECRET_KEY: TEST_KEY,
      PAYSTACK_PREFERRED_BANK: 'test-bank',
      PAYSTACK_WALLET_EMAIL_DOMAIN: 'wallets.example.com',
    };
    expect(loadConfig(paystack).payments.paystack).toMatchObject({
      walletsEnabled: false,
      payoutsEnabled: false,
    });
    expect(
      loadConfig({ ...paystack, PAYSTACK_WALLET_CREATION: 'on', PAYSTACK_PAYOUTS: 'on' }).payments.paystack,
    ).toMatchObject({ walletsEnabled: true, payoutsEnabled: true });
    expect(problemsOf({ ...paystack, PAYSTACK_PAYOUTS: 'yes' }).problems).toHaveLength(1);
    const production = {
      ...paystack,
      NODE_ENV: 'production',
      HOST: '127.0.0.1',
      SMTP_URL: 'smtp://mail.example.test:25',
      MAIL_FROM: 'AlphaKolect <no-reply@example.test>',
      WEB_APP_URL: 'https://app.example.test',
      PAYSTACK_SECRET_KEY: LIVE_KEY,
    };
    expect(
      loadConfig({ ...production, PAYSTACK_WALLET_CREATION: 'on' }).payments.paystack?.walletsEnabled,
    ).toBe(true);
    expect(problemsOf({ ...production, PAYSTACK_PAYOUTS: 'on' }).problems).toEqual([
      'PAYSTACK_PAYOUTS must be off in production: payout fees and stamp duty are not in the books yet',
    ]);
  });

  it('P9 rev 8: a test key outside production and a live key in it, so a developer’s machine cannot move real money', () => {
    const paystack = {
      ...valid,
      PAYMENT_PROVIDER: 'paystack',
      PAYSTACK_PREFERRED_BANK: 'test-bank',
      PAYSTACK_WALLET_EMAIL_DOMAIN: 'wallets.example.com',
    };
    expect(loadConfig({ ...paystack, PAYSTACK_SECRET_KEY: TEST_KEY }).payments.provider).toBe('paystack');
    const live = problemsOf({ ...paystack, PAYSTACK_SECRET_KEY: LIVE_KEY });
    expect(live.problems).toEqual(['PAYSTACK_SECRET_KEY must be a test key (sk_test_…) outside production']);
    const production = problemsOf({
      ...paystack,
      NODE_ENV: 'production',
      HOST: '127.0.0.1',
      SMTP_URL: 'smtp://mail.example.test:25',
      MAIL_FROM: 'AlphaKolect <no-reply@example.test>',
      WEB_APP_URL: 'https://app.example.test',
      PAYSTACK_SECRET_KEY: TEST_KEY,
    });
    expect(production.problems).toEqual(['PAYSTACK_SECRET_KEY must be a live key (sk_live_…) in production']);
    // Neither key is ever printed, and a malformed one is no key.
    expect(live.message).not.toContain('0123456789abcdef');
    expect(problemsOf({ ...paystack, PAYSTACK_SECRET_KEY: 'not-a-key' }).problems).toHaveLength(1);
    expect(
      problemsOf({
        ...paystack,
        PAYSTACK_SECRET_KEY: TEST_KEY,
        PAYSTACK_WEBHOOK_SIGNING_SECRET: 'x',
      }).problems,
    ).toHaveLength(1);
    expect(
      problemsOf({
        ...paystack,
        PAYSTACK_SECRET_KEY: TEST_KEY,
        PAYSTACK_WALLET_EMAIL_DOMAIN: 'no-dot',
      }).problems,
    ).toHaveLength(1);
  });

  it('ruling 4: in production the API refuses the worker’s connection; locally it is tolerated', () => {
    const url = 'postgresql://alphakolect_worker:x@127.0.0.1:5436/alphakolect'; // gitleaks:allow
    const production = {
      ...valid,
      NODE_ENV: 'production',
      HOST: '127.0.0.1',
      SMTP_URL: 'smtp://mail.example.test:25',
      MAIL_FROM: 'AlphaKolect <no-reply@example.test>',
      WEB_APP_URL: 'https://app.example.test',
      PAYMENT_PROVIDER: 'paystack',
      PAYSTACK_SECRET_KEY: LIVE_KEY,
      PAYSTACK_PREFERRED_BANK: 'wema-bank',
      PAYSTACK_WALLET_EMAIL_DOMAIN: 'wallets.example.com',
    };
    expect(() => assertApiConfig(loadConfig(production))).not.toThrow();
    let refused: unknown;
    try {
      assertApiConfig(loadConfig({ ...production, WORKER_DATABASE_URL: url }));
    } catch (err) {
      refused = err;
    }
    expect(refused).toBeInstanceOf(ConfigError);
    expect((refused as ConfigError).message).not.toContain(url);
    expect(() => assertApiConfig(loadConfig({ ...valid, WORKER_DATABASE_URL: url }))).not.toThrow();
  });

  it('P9-R1: the worker’s connection is its own, and only the worker needs it', () => {
    expect(loadConfig({ ...valid }).workerDatabaseUrl).toBeUndefined();
    const url = 'postgresql://alphakolect_worker:x@127.0.0.1:5436/alphakolect'; // gitleaks:allow
    expect(loadConfig({ ...valid, WORKER_DATABASE_URL: url }).workerDatabaseUrl).toBe(url);
    expect(problemsOf({ ...valid, WORKER_DATABASE_URL: 'https://not-a-database' }).problems).toHaveLength(1);
  });

  it('requires the email settings and the web app URL in production', () => {
    expect(problemsOf({ ...valid, NODE_ENV: 'production' }).problems).toEqual([
      'PAYMENT_PROVIDER must be paystack or disabled in production',
      'SMTP_URL is required in production',
      'MAIL_FROM is required in production',
      'WEB_APP_URL is required in production',
      'HOST must be a loopback address (127.0.0.0/8, ::1 or localhost) in production',
    ]);
    const config = loadConfig({
      ...valid,
      NODE_ENV: 'production',
      HOST: '127.0.0.1',
      SMTP_URL: 'smtps://mailer:pw@smtp.example.com:465', // gitleaks:allow
      MAIL_FROM: 'AlphaKolect <no-reply@alphakolect.com>',
      WEB_APP_URL: 'https://app.alphakolect.com/',
      PAYMENT_PROVIDER: 'paystack',
      PAYSTACK_SECRET_KEY: LIVE_KEY,
      PAYSTACK_PREFERRED_BANK: 'wema-bank',
      PAYSTACK_WALLET_EMAIL_DOMAIN: 'wallets.example.com',
    });
    expect(config.webAppUrl).toBe('https://app.alphakolect.com');
  });

  it('rejects a non-SMTP SMTP_URL without echoing it, and a WEB_APP_URL with a path', () => {
    const { problems, message } = problemsOf({
      ...valid,
      SMTP_URL: 'https://user:do-not-print-me@mail.example.com', // gitleaks:allow
      WEB_APP_URL: 'https://app.alphakolect.com/login',
    });
    expect(problems.map((p) => p.split(' ')[0])).toEqual(['SMTP_URL', 'WEB_APP_URL']);
    expect(message).not.toContain('do-not-print-me');
  });

  it('trusts only reverse proxies named by address (default: this host)', () => {
    expect(loadConfig(valid).trustProxy).toEqual(['loopback']);
    expect(loadConfig({ ...valid, TRUST_PROXY: 'false' }).trustProxy).toBe(false);
    expect(
      loadConfig({ ...valid, TRUST_PROXY: 'loopback, 10.0.0.5, 192.168.10.0/24, fd00::/8' }).trustProxy,
    ).toEqual(['loopback', '10.0.0.5', '192.168.10.0/24', 'fd00::/8']);
  });

  it.each([
    ['a hop count (trusts whoever connects)', '1'],
    ['another hop count', '2'],
    ['a broad named range', 'uniquelocal'],
    ['an impossible prefix', '10.0.0.0/33'],
    ['not an address', 'nginx.internal'],
    ['empty', ' '],
  ])('rejects TRUST_PROXY as %s', (_label, value) => {
    expect(problemsOf({ ...valid, TRUST_PROXY: value }).problems).toEqual([
      expect.stringMatching(/^TRUST_PROXY must be "false", or a comma-separated list/),
    ]);
  });

  it('accepts a cookie domain and rejects look-alikes', () => {
    expect(loadConfig({ ...valid, COOKIE_DOMAIN: '.alphakolect.com' }).cookieDomain).toBe('.alphakolect.com');
    for (const bad of ['alphakolect_com', '.alphakolectXcom', 'https://alphakolect.com']) {
      expect(problemsOf({ ...valid, COOKIE_DOMAIN: bad }).problems[0], bad).toMatch(/^COOKIE_DOMAIN/);
    }
  });
});
