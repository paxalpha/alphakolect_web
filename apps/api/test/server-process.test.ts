import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { connect, createServer, type AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, inject, it } from 'vitest';
import { newSigningJwk } from './support/keys.js';

// The real API process (src/server.ts), stopped by SIGTERM while a request is still arriving and the thread pool is busy (F-11).
// The server ends with process.exit right after its last request: an asynchronous log destination can then write that request's
// line before 'Shutting down', which is still waiting for a pool thread.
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

describe.skipIf(process.platform === 'win32')('the API process (Linux)', () => {
  it(
    'F-11: writes its last two shutdown lines in order even while the thread pool is busy',
    { timeout: 150_000 },
    async () => {
      const port = await freePort();
      const child = spawn(
        process.execPath,
        [
          '--conditions=@alphakolect/source',
          '--import',
          'tsx',
          '--import',
          './test/payments/support/busy-threadpool.mjs',
          'src/server.ts',
        ],
        {
          cwd: apiDir,
          env: {
            PATH: process.env.PATH ?? '',
            HOME: process.env.HOME ?? '',
            UV_THREADPOOL_SIZE: '1',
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
        if (child.exitCode !== null || Date.now() > deadline)
          throw new Error(`The API did not start: ${err}`);
        await pause(100);
      }
      // The writer has had time to settle, so 'Shutting down' will be the write in flight.
      await pause(2_000);

      // A request whose body has not arrived: close() waits for it, and nothing is logged for it yet.
      const socket = connect({ host: '127.0.0.1', port });
      let response = '';
      socket.on('data', (chunk: Buffer) => (response += chunk.toString('utf8')));
      await new Promise<void>((resolve, reject) => {
        socket.once('error', reject);
        socket.once('connect', () => resolve());
      });
      socket.write(
        'POST /v1/nowhere HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\n' +
          'Content-Length: 2\r\nConnection: close\r\n\r\n',
      );
      await pause(300);
      child.kill('SIGTERM');
      await pause(100);
      socket.write('{}');

      expect(await exit).toBe(0);
      expect(response).toMatch(/^HTTP\/1\.1 404/);
      const messages = out
        .split('\n')
        .filter(Boolean)
        .map((line) => (JSON.parse(line) as { msg?: string }).msg);
      expect(messages).toContain('Shutting down');
      expect(messages).toContain('request completed');
      expect(messages.indexOf('Shutting down')).toBeLessThan(messages.indexOf('request completed'));
    },
  );
});
