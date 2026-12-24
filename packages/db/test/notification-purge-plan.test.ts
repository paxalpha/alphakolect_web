import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectAs } from './support/db.js';

// The notice clean-up finds its rows by index, not by reading every notice (P12 D11). The query explained is the
// function's own, taken from the catalog, so the check follows the function.

let owner: pg.Client;
beforeAll(async () => {
  owner = await connectAs('migrator');
});
afterAll(async () => {
  await owner.end();
});

describe('the plan of notifications.purge_old', () => {
  it('uses the two retention indexes and never scans the whole table', async () => {
    const {
      rows: [fn],
    } = await owner.query(
      `SELECT prosrc FROM pg_proc WHERE oid = 'notifications.purge_old(integer)'::regprocedure`,
    );
    const select = /WITH gone AS \(([\s\S]*?)\)\s*DELETE/
      .exec(fn.prosrc as string)![1]!
      .replace('p_batch', '100');
    await owner.query('BEGIN');
    try {
      const {
        rows: [who],
      } = await owner.query(
        `INSERT INTO identity.identities (email, email_verified_at) VALUES ($1, now()) RETURNING id`,
        [`plan-${randomBytes(6).toString('hex')}@example.test`],
      );
      // mostly recent notices, read and unread, and a few past each limit
      await owner.query(
        `INSERT INTO notifications.notifications
           (identity_id, audience, event_id, rule_id, type, title, body, created_at, read_at)
         SELECT $1, 'platform', util.uuid_v7(), 'r', 't', 't', 'b',
                now() - CASE WHEN g % 500 = 0 THEN interval '300 days' ELSE make_interval(hours => g % 1000) END,
                CASE WHEN g % 2 = 0 THEN NULL
                     WHEN g % 501 = 0 THEN now() - interval '120 days'
                     ELSE now() - make_interval(hours => g % 500) END
           FROM generate_series(1, 40000) g`,
        [who.id],
      );
      await owner.query('ANALYZE notifications.notifications');
      const { rows } = await owner.query(`EXPLAIN (FORMAT JSON) ${select}`);
      const plan = JSON.stringify(rows[0]['QUERY PLAN']);
      expect(plan).toContain('notifications_read_at_idx');
      expect(plan).toContain('notifications_unread_age_idx');
      expect(plan).not.toContain('Seq Scan');
    } finally {
      await owner.query('ROLLBACK');
    }
  });
});
