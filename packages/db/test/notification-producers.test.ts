import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectAs } from './support/db.js';

// Who may write a notice. The relay's hold is system-wide, so every producer is listed here by name and reads the
// hold's row under a shared lock before it writes; a new one is added deliberately.

const PRODUCERS = ['jobs.record_event_dispatched', 'support.fan_out_announcements'];

let owner: pg.Client;
beforeAll(async () => {
  owner = await connectAs('migrator');
});
afterAll(async () => {
  await owner.end();
});

describe('the producers of notices', () => {
  it('are the listed functions, and each takes the hold into account', async () => {
    const { rows } = await owner.query<{ name: string; def: string }>(
      `SELECT n.nspname || '.' || p.proname AS name, p.prosrc AS def
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE p.prosrc ~* 'INSERT[[:space:]]+INTO[[:space:]]+"?notifications"?[.]"?notifications"?'
        ORDER BY 1`,
    );
    expect(rows.map((row) => row.name)).toEqual(PRODUCERS);
    for (const row of rows) {
      expect(row.def, row.name).toMatch(/FROM jobs\.relay_state r WHERE r\.id = 1 FOR SHARE/);
      expect(row.def, row.name).toContain('JOBS_RELAY_NOT_RUNNING');
    }
  });
});
