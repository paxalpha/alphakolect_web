import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { connect, createServer, type AddressInfo } from 'node:net';
import { networkInterfaces } from 'node:os';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, inject, it } from 'vitest';
import { newSigningJwk } from '../support/keys.js';

// The real processes, started as production with payments disabled: the API boots with no provider key, listens only on
// the address HOST names, and refuses the webhook; the payments worker refuses to start and says why.

const apiDir = fileURLToPath(new URL('../..', import.meta.url));
const children: ChildProcessWithoutNullStreams[] = [];
afterAll(() => {
  for (const child of children) if (child.exitCode === null) child.kill('SIGKILL');
});

const freePort = () =>
  new Promise<number>((resolve) => {
    const server = createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });

/** Starts `entry` with a production environment of nothing but what is given here: no provider key anywhere. */
async function start(entry: 'src/server.ts' | 'src/worker.ts', extra: Record<string, string>) {
  const child = spawn(process.execPath, ['--conditions=@alphakolect/source', '--import', 'tsx', entry], {
    cwd: apiDir,
    env: {
      PATH: process.env.PATH ?? '',
      HOME: process.env.HOME ?? '',
      SystemRoot: process.env.SystemRoot ?? '',
      NODE_ENV: 'production',
      PAYMENT_PROVIDER: 'disabled',
      AUTH_SIGNING_JWK: JSON.stringify(await newSigningJwk('disabled-boot')),
      MFA_ENCRYPTION_KEY: `boot:${randomBytes(32).toString('base64')}`,
      SMTP_URL: 'smtp://127.0.0.1:1025',
      MAIL_FROM: 'AlphaKolect <no-reply@example.test>',
      WEB_APP_URL: 'https://app.example.test',
      ...extra,
    },
  });
  children.push(child);
  const output = { out: '', err: '' };
  child.stdout.on('data', (chunk: Buffer) => (output.out += chunk.toString('utf8')));
  child.stderr.on('data', (chunk: Buffer) => (output.err += chunk.toString('utf8')));
  const exit = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));
  return { child, output, exit };
}

async function until(condition: () => boolean, what: () => string, ms = 60_000) {
  const deadline = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out: ${what()}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** Whether anything accepts a connection there. */
const accepts = (host: string, port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = connect({ host, port });
    const done = (answer: boolean) => {
      socket.destroy();
      resolve(answer);
    };
    socket.setTimeout(3_000, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });

describe('production with payments disabled', () => {
  it(
    'the API boots without a provider key, listens on HOST alone, and refuses the webhook',
    {
      timeout: 90_000,
    },
    async () => {
      const port = await freePort();
      const api = await start('src/server.ts', {
        DATABASE_URL: inject('apiDatabaseUrl'),
        HOST: '127.0.0.1',
        PORT: String(port),
      });
      await until(
        () => api.output.out.includes('API listening') || api.child.exitCode !== null,
        () => api.output.err,
      );
      expect(api.child.exitCode, api.output.err).toBeNull();
      const base = `http://127.0.0.1:${port}`;
      expect((await fetch(`${base}/v1/health`)).status).toBe(200);
      const webhook = await fetch(`${base}/v1/webhooks/paystack`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      expect(webhook.status).toBe(503);
      expect(await webhook.json()).toMatchObject({ error: { code: 'PAYMENTS_UNAVAILABLE' } });

      // Nothing answers on this machine's other addresses.
      const others = Object.values(networkInterfaces())
        .flatMap((list) => list ?? [])
        .filter((a) => a.family === 'IPv4' && !a.internal)
        .map((a) => a.address);
      for (const address of others) expect(await accepts(address, port), address).toBe(false);

      api.child.kill('SIGTERM');
      await api.exit;
    },
  );

  it('the API refuses to start unless HOST is a loopback address (R1-15)', { timeout: 90_000 }, async () => {
    const unsafe: Record<string, string>[] = [{}, { HOST: '0.0.0.0' }];
    for (const host of unsafe) {
      const port = await freePort();
      const api = await start('src/server.ts', {
        DATABASE_URL: inject('apiDatabaseUrl'),
        PORT: String(port),
        ...host,
      });
      expect(await api.exit).toBe(1);
      expect(api.output.err).toContain('HOST must be a loopback address');
      expect(api.output.out).not.toContain('API listening');
    }
  });

  it('the payments worker refuses to start, and says why', { timeout: 90_000 }, async () => {
    const worker = await start('src/worker.ts', {
      DATABASE_URL: inject('apiDatabaseUrl'),
      WORKER_DATABASE_URL: inject('workerDatabaseUrl'),
      // The configuration is one for both processes; the worker listens on nothing.
      HOST: '127.0.0.1',
    });
    // 78, not a failure's 1: what a supervisor is told not to restart.
    expect(await worker.exit).toBe(78);
    expect(worker.output.err).toContain('PAYMENT_PROVIDER is disabled');
    expect(worker.output.out).not.toContain('Worker running');
  });
});
