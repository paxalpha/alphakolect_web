import { afterAll, expect, inject, it } from 'vitest';
import { createDb } from '../src/platform/db.js';

// The database closing a connection (a restart, a failover) must not end the process: the next request gets a new one.
// Without a listener the 'error' event is uncaught, which fails this run.

const db = createDb(inject('apiDatabaseUrl'));
// The same role: a role may terminate its own connections.
const other = createDb(inject('apiDatabaseUrl'));
afterAll(async () => {
  await db.close();
  await other.close();
});

const backend = 'SELECT pg_backend_pid() AS pid';
const terminate = async (pid: number) => {
  await other.query('SELECT pg_terminate_backend($1)', [pid]);
  // Long enough for the closed connection to be noticed.
  await new Promise((resolve) => setTimeout(resolve, 500));
};

it('carries on after an idle connection is closed by the database', async () => {
  const [first] = await db.query<{ pid: number }>(backend);
  await terminate(first!.pid);
  const [next] = await db.query<{ pid: number }>(backend);
  expect(next!.pid).not.toBe(first!.pid);
});

it('fails the transaction, not the process, when its connection is closed between statements', async () => {
  await expect(
    db.transaction(async (tx) => {
      const [row] = await tx.query<{ pid: number }>(backend);
      await terminate(row!.pid);
      await tx.query('SELECT 1');
    }),
  ).rejects.toThrow();
  await expect(db.query('SELECT 1')).resolves.toHaveLength(1);
});
