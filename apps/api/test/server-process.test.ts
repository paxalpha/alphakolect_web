import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { connect, createServer, type AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, inject, it } from 'vitest';
import { newSigningJwk } from './support/keys.js';

// The real API process (src/server.ts): stopped by SIGTERM while a request is still arriving and the thread pool is busy
// (F-11), and asked twice on one connection with a pause between. For F-11: the server ends with process.exit right after
// its last request, so an asynchronous log destination can write that request's line before 'Shutting down', which is
// still waiting for a pool thread.
//
// Linux only (GitHub Actions): on Windows Node cannot deliver SIGTERM to a process.

const apiDir = fileURLToPath(new URL('..', import.meta.url));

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

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The API as its own process, once it is listening; `output` is what it has written to stdout so far. */
async function startApi(imports: string[] = [], extraEnv: Record<string, string> = {}) {
  const port = await freePort();
  const child = spawn(
    process.execPath,
    ['--conditions=@alphakolect/source', '--import', 'tsx', ...imports, 'src/server.ts'],
    {
      cwd: apiDir,
      env: {
        PATH: process.env.PATH ?? '',
        HOME: process.env.HOME ?? '',
        ...extraEnv,
        PORT: String(port),
        DATABASE_URL: inject('apiDatabaseUrl'),
        AUTH_SIGNING_JWK: JSON.stringify(await newSigningJwk('server-process-test')),
        MFA_ENCRYPTION_KEY: `server-process:${randomBytes(32).toString('base64')}`,
      },
    },
  );
  children.push(child);
  let out = '';
  let err = '';
  child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString('utf8')));
  child.stderr.on('data', (chunk: Buffer) => (err += chunk.toString('utf8')));
  const exit = new Promise<number | null>((resolve) => child.on('close', (code) => resolve(code)));

  const deadline = Date.now() + 120_000;
  while (!out.includes('API listening')) {
    if (child.exitCode !== null || Date.now() > deadline) throw new Error(`The API did not start: ${err}`);
    await pause(100);
  }
  return { port, child, exit, output: () => out };
}

/** A connection to the API, and what has arrived on it. */
async function open(port: number) {
  const socket = connect({ host: '127.0.0.1', port });
  let response = '';
  socket.on('data', (chunk: Buffer) => (response += chunk.toString('utf8')));
  await new Promise<void>((resolve, reject) => {
    socket.once('error', reject);
    socket.once('connect', () => resolve());
  });
  return { socket, received: () => response };
}

describe.skipIf(process.platform === 'win32')('the API process (Linux)', () => {
  it(
    'F-11: writes its last two shutdown lines in order even while the thread pool is busy',
    { timeout: 150_000 },
    async () => {
      const { port, child, exit, output } = await startApi(
        ['--import', './test/payments/support/busy-threadpool.mjs'],
        { UV_THREADPOOL_SIZE: '1' },
      );
      // The writer has had time to settle, so 'Shutting down' will be the write in flight.
      await pause(2_000);

      // A request whose body has not arrived: close() waits for it, and nothing is logged for it yet.
      const { socket, received } = await open(port);
      socket.write(
        'POST /v1/nowhere HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\n' +
          'Content-Length: 2\r\nConnection: close\r\n\r\n',
      );
      await pause(300);
      child.kill('SIGTERM');
      await pause(100);
      socket.write('{}');

      expect(await exit).toBe(0);
      expect(received()).toMatch(/^HTTP\/1\.1 404/);
      const messages = output()
        .split('\n')
        .filter(Boolean)
        .map((line) => (JSON.parse(line) as { msg?: string }).msg);
      expect(messages).toContain('Shutting down');
      expect(messages).toContain('request completed');
      expect(messages.indexOf('Shutting down')).toBeLessThan(messages.indexOf('request completed'));
    },
  );

  // Node closes an idle connection after 5 s by default. The web server's proxy reuses its connections, and a request
  // sent on one as it closed failed with ECONNRESET.
  it('answers a second request on a connection left idle for 8 s', { timeout: 150_000 }, async () => {
    const { port, child, exit } = await startApi();
    const { socket, received } = await open(port);
    const answers = () => received().match(/HTTP\/1\.1 404/g)?.length ?? 0;
    const ask = async (nth: number) => {
      socket.write('GET /v1/nowhere HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n');
      const deadline = Date.now() + 10_000;
      while (answers() < nth && !socket.readableEnded && Date.now() < deadline) await pause(50);
      expect(answers()).toBe(nth);
    };

    await ask(1);
    await pause(8_000);
    expect(socket.readableEnded).toBe(false);
    await ask(2);

    socket.destroy();
    child.kill('SIGTERM');
    expect(await exit).toBe(0);
  });
});
