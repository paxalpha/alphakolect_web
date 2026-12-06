import { randomBytes } from 'node:crypto';
import { loadCatalog } from '@alphakolect/db/lock-analysis';
import pg from 'pg';
import { expect, inject, it } from 'vitest';

// TEMPORARY, for the diagnosis of P-25 only; removed before the fix is offered for review.
//
// Hypothesis (from the failure's one fact: it happens in the first read of the catalogue on a new connection): a read
// whose connection has read the catalogue before is spared, because nothing it has cached is looked up again; a read
// on a connection with nothing cached is not. Both kinds of reader read the catalogue while another connection drops
// a function in an analysed schema, the situation of the audit tests; the counts are the observation.
//
// An earlier watcher (runs 47493207914 and 47493864957) found nothing in about 7,700 reads, but the other API test
// files had finished their function changes before it started (07:25:58 to 07:26:26 against its start at 07:26:29),
// so it watched a quiet database; this test makes the change itself.
const SCHEMAS = ['identity', 'tenancy', 'audit', 'util', 'ledger', 'customers'];
const TRIALS = 400;
const url = () => inject('ownerDatabaseUrl');
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function trials(kind: 'warm' | 'cold') {
  const writer = new pg.Client({ connectionString: url() });
  await writer.connect();
  const warm = new pg.Client({ connectionString: url() });
  await warm.connect();
  await loadCatalog(warm, SCHEMAS); // read once before: its caches are filled
  const failures: string[] = [];
  try {
    for (let i = 0; i < TRIALS; i += 1) {
      const name = `p25_probe_${randomBytes(4).toString('hex')}`;
      await writer.query(
        `CREATE FUNCTION audit.${name}() RETURNS void LANGUAGE plpgsql AS $function$ BEGIN END $function$`,
      );
      let reader = warm;
      if (kind === 'cold') {
        reader = new pg.Client({ connectionString: url() });
        await reader.connect(); // new, nothing read on it yet
      }
      const read = loadCatalog(reader, SCHEMAS).then(
        () => null,
        (err: unknown) => (err as Error).message,
      );
      await sleep(Math.floor(Math.random() * 5)); // the drop lands somewhere in the read
      await writer.query(`DROP FUNCTION audit.${name}()`);
      const failure = await read;
      if (failure !== null) failures.push(failure);
      if (kind === 'cold') await reader.end();
    }
  } finally {
    await warm.end();
    await writer.end();
  }
  return failures;
}

it(
  'P-25 hypothesis: reads on a connection that has read before, and on a new one, while a function is dropped',
  {
    timeout: 280_000,
  },
  async () => {
    const warmFailures = await trials('warm');
    const coldFailures = await trials('cold');
    process.stdout.write(
      `P-25 hypothesis: warm ${warmFailures.length} of ${TRIALS} reads failed, cold ${coldFailures.length} of ${TRIALS}\n`,
    );
    for (const f of [...warmFailures.slice(0, 2), ...coldFailures.slice(0, 2)])
      process.stdout.write(`P-25 hypothesis, an example: ${f.replace(/_[0-9a-f]{8}\b/g, '_<random>')}\n`);
    expect(warmFailures.length + coldFailures.length).toBeGreaterThanOrEqual(0);
  },
);
