// A comparable description of a database: every table's row count and content hash, sequences, functions, privileges,
// policies, triggers, constraints and indexes. It holds hashes and names, never a row.
//
//   node infrastructure/ops/fingerprint.mjs --database <name> --out <file>
//   node infrastructure/ops/fingerprint.mjs --compare <file> --with <file>
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ADMIN,
  OperationError,
  ROOT,
  SERVICE,
  compose,
  databaseName,
  inDatabase,
  options,
  required,
  run,
  say,
} from './lib.mjs';

const lines = (path) => readFileSync(path, 'utf8').split('\n').filter(Boolean);

run(() => {
  const found = options();
  if (found.compare !== undefined) {
    const first = lines(required(found, 'compare'));
    const second = lines(required(found, 'with'));
    if (first.length === 0) throw new OperationError('the first fingerprint is empty');
    const inSecond = new Set(second);
    const inFirst = new Set(first);
    const differences = [
      ...first.filter((line) => !inSecond.has(line)).map((line) => `- ${line}`),
      ...second.filter((line) => !inFirst.has(line)).map((line) => `+ ${line}`),
    ];
    if (differences.length > 0)
      throw new OperationError(`the databases differ:\n${differences.slice(0, 60).join('\n')}`);
    say(`the databases match: ${first.length} items compared`);
    return;
  }
  const database = databaseName(required(found, 'database'));
  const out = required(found, 'out');
  const inside = '/tmp/ak-fingerprint.sql';
  rmSync(out, { force: true });
  compose(['cp', join(ROOT, 'infrastructure', 'ops', 'fingerprint.sql'), `${SERVICE}:${inside}`]);
  const text = inDatabase([
    'psql',
    '-X',
    '-q',
    '-v',
    'ON_ERROR_STOP=1',
    '-U',
    ADMIN,
    '-d',
    database,
    '-At',
    '-f',
    inside,
  ]);
  writeFileSync(out, text.replace(/\r/g, ''));
  say(`fingerprint of ${database}: ${lines(out).length} items written to ${out}`);
});
