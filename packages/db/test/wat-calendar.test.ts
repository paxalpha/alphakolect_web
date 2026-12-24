import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectAs } from './support/db.js';

let migrator: pg.Client;

beforeAll(async () => {
  migrator = await connectAs('migrator');
  await migrator.query("SET TIME ZONE 'Pacific/Honolulu'");
});

afterAll(async () => {
  await migrator?.end();
});

describe('the WAT business calendar', () => {
  it.each([
    ['2026-03-01T22:59:59Z', '2026-03-01'],
    ['2026-03-01T22:59:59.999999Z', '2026-03-01'],
    ['2026-03-01T23:00:00Z', '2026-03-02'],
    ['2026-03-01T23:00:01Z', '2026-03-02'],
    ['2026-12-31T23:00:00Z', '2027-01-01'],
    ['2028-02-28T23:00:00Z', '2028-02-29'],
  ])('maps %s to %s even in a non-WAT session', async (instant, expectedDate) => {
    const { rows } = await migrator.query('SELECT util.wat_date($1::timestamptz)::text AS day', [instant]);
    expect(rows).toEqual([{ day: expectedDate }]);
  });

  it.each(['UTC', 'Africa/Lagos', 'America/New_York'])(
    'returns the same WAT day and midnight in a %s session',
    async (timezone) => {
      await migrator.query("SELECT set_config('TimeZone', $1, false)", [timezone]);
      const { rows } = await migrator.query(`
        SELECT
          util.wat_date(TIMESTAMPTZ '2026-03-01 23:00:00+00') = DATE '2026-03-02' AS date_matches,
          util.wat_midnight(DATE '2026-03-02') = TIMESTAMPTZ '2026-03-01 23:00:00+00' AS instant_matches
      `);
      expect(rows).toEqual([{ date_matches: true, instant_matches: true }]);
    },
  );

  it.each(['2026-01-28', '2026-01-29', '2026-01-30', '2026-01-31', '2028-02-29'])(
    'separates %s from its previous day at WAT midnight',
    async (date) => {
      const { rows } = await migrator.query(
        `SELECT
           util.wat_date(util.wat_midnight($1::date)) = $1::date AS same_day,
           util.wat_date(util.wat_midnight($1::date) - INTERVAL '1 microsecond') = $1::date - 1 AS previous_day`,
        [date],
      );
      expect(rows).toEqual([{ same_day: true, previous_day: true }]);
    },
  );

  it('uses the transaction clock when omitted and preserves explicit nulls', async () => {
    const { rows } = await migrator.query(`
      SELECT
        util.wat_date() = util.wat_date(now()) AS uses_transaction_clock,
        util.wat_date(NULL) AS null_date,
        util.wat_midnight(NULL) AS null_instant
    `);
    expect(rows).toEqual([{ uses_transaction_clock: true, null_date: null, null_instant: null }]);
  });

  it('pins the invocation mode, volatility and search path', async () => {
    const { rows } = await migrator.query(`
      SELECT proname, provolatile, prosecdef, proconfig
      FROM pg_catalog.pg_proc
      WHERE oid IN ('util.wat_date(timestamptz)'::regprocedure, 'util.wat_midnight(date)'::regprocedure)
      ORDER BY proname
    `);
    expect(rows).toEqual([
      {
        proname: 'wat_date',
        provolatile: 's',
        prosecdef: false,
        proconfig: ['search_path=pg_catalog, pg_temp'],
      },
      {
        proname: 'wat_midnight',
        provolatile: 'i',
        prosecdef: false,
        proconfig: ['search_path=pg_catalog, pg_temp'],
      },
    ]);
  });
});
