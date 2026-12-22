import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectAs } from './support/db.js';
import { loadCatalog } from './support/lock-analysis.js';

// P-25, reproduced without depending on timing. The catalogue read lists functions from its query's snapshot, but
// pg_get_functiondef looks each one up again, in the catalogue as it is at that moment. A function dropped in between
// is listed and has no definition. In a READ COMMITTED read the two moments are microseconds apart, which is why the
// failure was intermittent; a REPEATABLE READ transaction holds the list's snapshot open, so the drop can be placed
// between them every time.

let reader: pg.Client;
let writer: pg.Client;
beforeAll(async () => {
  reader = await connectAs('migrator');
  writer = await connectAs('migrator');
});
afterAll(async () => {
  await reader.end();
  await writer.end();
});

describe('the lock analysis’ catalogue read, with a function dropped under it (P-25)', () => {
  it('lists the dropped function without a definition, and fails naming it rather than going on', async () => {
    const name = `p25_dropped_${randomBytes(4).toString('hex')}`;
    await writer.query(
      `CREATE FUNCTION util.${name}() RETURNS void LANGUAGE plpgsql AS $function$ BEGIN END $function$`,
    );
    try {
      await reader.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
      await reader.query('SELECT 1'); // the snapshot that will list the function
      await writer.query(`DROP FUNCTION util.${name}()`);
      await expect(loadCatalog(reader, ['util'])).rejects.toThrow(
        new RegExp(`no definition for 1 listed function\\(s\\): util\\.${name} \\(oid \\d+\\)`),
      );
    } finally {
      await reader.query('ROLLBACK');
      await writer.query(`DROP FUNCTION IF EXISTS util.${name}()`);
    }
  });

  it('control: a function that stays is read with its definition', async () => {
    const name = `p25_stays_${randomBytes(4).toString('hex')}`;
    await writer.query(
      `CREATE FUNCTION util.${name}() RETURNS void LANGUAGE plpgsql AS $function$ BEGIN END $function$`,
    );
    try {
      const catalog = await loadCatalog(reader, ['util']);
      expect(catalog.functions.find((f) => f.name === name)?.def).toContain('$function$');
    } finally {
      await writer.query(`DROP FUNCTION util.${name}()`);
    }
  });
});
