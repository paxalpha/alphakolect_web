import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { connectAs, SQLSTATE } from './support/db.js';
import { FIXTURE } from './support/fixtures.js';
import {
  claim,
  clearOutbox,
  complete,
  enqueue,
  hold,
  resetOutbox,
  retry,
  type Claimed,
} from './support/outbox.js';

// The outbox's two-connection cases (O-7; §12.1.2), staged and repeated 50 times each, as lock-races.test.ts stages
// P5's: the first transaction holds its footprint, the second is shown to wait for it (pg_locks) or not to wait at all,
// and its outcome is then the one the plan requires. A deadlock (40P01) or any other error fails.

const RUNS = 50;
const A = FIXTURE.A.merchantId;

let c1: pg.Client;
let c2: pg.Client;
let watcher: pg.Client;
beforeAll(async () => {
  [c1, c2, watcher] = await Promise.all([
    connectAs('migrator'),
    connectAs('migrator'),
    connectAs('migrator'),
  ]);
});
beforeEach(() => resetOutbox(watcher));
afterAll(async () => {
  await clearOutbox(watcher);
  await Promise.all([c1, c2, watcher].map((c) => c.end()));
});

async function waitsForALock(backend: number) {
  for (let i = 0; i < 400; i++) {
    const { rowCount } = await watcher.query(`SELECT 1 FROM pg_locks WHERE pid = $1 AND NOT granted`, [
      backend,
    ]);
    if (rowCount) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`backend ${backend} never waited for a lock`);
}

/** `first` holds its footprint on c1; `second` starts on c2 and waits; c1 commits; c2's result. */
async function race<T>(first: () => Promise<unknown>, second: () => Promise<T>): Promise<T> {
  const backend = (await c2.query(`SELECT pg_backend_pid() AS pid`)).rows[0].pid as number;
  await c1.query('BEGIN');
  await first();
  await c2.query('BEGIN');
  const pending = second().then(
    async (r) => {
      await c2.query('COMMIT');
      return r;
    },
    async (e) => {
      await c2.query('ROLLBACK');
      throw e;
    },
  );
  await waitsForALock(backend);
  await c1.query('COMMIT');
  return pending;
}

const code = (p: Promise<unknown>) =>
  p.then(
    () => 'ok',
    (e: { code?: string }) => e.code,
  );

/** A producer's own lock on its subject's row (here the business's), taken before the event (§12.1.2 R1/R5). */
const lockSubject = (c: pg.Client) =>
  c.query(`SELECT 1 FROM tenancy.merchants WHERE id = $1 FOR NO KEY UPDATE`, [A]);

const events = async () =>
  (await watcher.query(`SELECT count(*)::int AS n FROM jobs.outbox_events`)).rows[0].n as number;

describe('two workers', () => {
  it('never hold the same event, and neither waits for the other', async () => {
    for (let run = 0; run < RUNS; run++) {
      for (const n of [1, 2, 3, 4]) {
        await enqueue(watcher, { merchantId: A, subject: `w:${run}:${n}`, key: `w:${run}:${n}` });
      }
      await c1.query('BEGIN');
      await c2.query('BEGIN');
      const one = await claim(c1, 2);
      const two = await claim(c2, 100); // both transactions are open: this must not wait
      await c1.query('COMMIT');
      await c2.query('COMMIT');
      expect(one).toHaveLength(2);
      expect(two).toHaveLength(2);
      expect(new Set([...one, ...two].map((c) => c.event_id)).size).toBe(4);
      expect(await claim(watcher)).toEqual([]);
    }
  }, 120_000);
});

describe('two producers', () => {
  it('of one subject serialize on the subject’s row, and the retry is told it is one', async () => {
    for (let run = 0; run < RUNS; run++) {
      const event = { merchantId: A, subject: `p:${run}`, key: `p:${run}` };
      let firstId = '';
      const second = await race(
        async () => {
          await lockSubject(c1);
          firstId = (await enqueue(c1, event)).event_id;
        },
        async () => {
          await lockSubject(c2);
          return enqueue(c2, event);
        },
      );
      expect(second).toEqual({ event_id: firstId, outcome: 'duplicate' });
    }
    expect(await events()).toBe(RUNS);
  }, 120_000);

  it('of different subjects with one key: the second waits and is refused, leaving nothing', async () => {
    for (let run = 0; run < RUNS; run++) {
      const outcome = await race(
        () => enqueue(c1, { merchantId: A, subject: `x:${run}`, key: `k:${run}` }),
        () => code(enqueue(c2, { merchantId: A, subject: `y:${run}`, key: `k:${run}` })),
      );
      expect(outcome).toBe(SQLSTATE.uniqueViolation);
    }
    expect(await events()).toBe(RUNS);
    const { rows } = await watcher.query(
      `SELECT count(*)::int AS n FROM jobs.subject_sequences WHERE subject_key LIKE $1`,
      [`${A}:y:%`],
    );
    expect(rows[0].n).toBe(0);
  }, 120_000);
});

describe('two first events of one subject, without the subject lock', () => {
  it('one is written; the other is told to retry, leaves nothing, and its retry is a duplicate', async () => {
    for (let run = 0; run < RUNS; run++) {
      const event = { merchantId: A, subject: `first:${run}`, key: `first:${run}` };
      let firstId = '';
      const error = await race(
        async () => (firstId = (await enqueue(c1, event)).event_id),
        () =>
          enqueue(c2, event).then(
            () => ({ code: 'ok', message: '' }),
            (e: { code: string; message: string }) => ({ code: e.code, message: e.message }),
          ),
      );
      expect(error.code).toBe('40001');
      expect(error.message).toContain('JOBS_ENQUEUE_RETRY');
      expect(await enqueue(c2, event)).toEqual({ event_id: firstId, outcome: 'duplicate' });
    }
    const { rows } = await watcher.query(
      `SELECT (SELECT count(*)::int FROM jobs.outbox_events) AS events,
              (SELECT count(*)::int FROM jobs.subject_sequences) AS subjects,
              (SELECT count(*)::int FROM jobs.dedupe_keys) AS keys,
              (SELECT sum(last_sequence)::int FROM jobs.subject_sequences) AS sequences`,
    );
    expect(rows[0]).toEqual({ events: RUNS, subjects: RUNS, keys: RUNS, sequences: RUNS });
  }, 120_000);
});

describe('a hold and a completion', () => {
  const claimed = async (run: number): Promise<Claimed> => {
    await enqueue(watcher, { merchantId: A, subject: `h:${run}`, key: `h:${run}` });
    return (await claim(watcher, 1))[0]!;
  };
  const running = () => watcher.query(`UPDATE jobs.relay_state SET state = 'running' WHERE id = 1`);

  it('hold first: the completion and the retry wait, then fail', async () => {
    for (let run = 0; run < RUNS; run++) {
      const c = await claimed(run);
      const outcome = await race(
        () => hold(c1),
        () => code(run % 2 ? complete(c2, c) : retry(c2, c)),
      );
      expect(outcome).toBe('55000');
      await running();
    }
  }, 120_000);

  it('completion first: the hold waits for it, and the completion stands', async () => {
    for (let run = 0; run < RUNS; run++) {
      const c = await claimed(run);
      await race(
        async () => expect(await complete(c1, c)).toBe('dispatched'),
        () => hold(c2),
      );
      await running();
    }
    const { rows } = await watcher.query(
      `SELECT count(*)::int AS n FROM jobs.outbox_events WHERE state = 'dispatched'`,
    );
    expect(rows[0].n).toBe(RUNS);
  }, 120_000);
});
