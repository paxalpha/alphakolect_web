// Exports one business's pilot records as encrypted CSV files, outside the repository. Read-only: it changes nothing.
//
//   node infrastructure/ops/export.mjs --list-businesses
//   node infrastructure/ops/export.mjs --business <uuid> --out <folder>
//
// Needs ALPHAKOLECT_BACKUP_KEY_FILE. Sign-in data (identity) and the activity record (audit) are not exported.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ADMIN,
  MAIN_DATABASE,
  OperationError,
  databaseName,
  encryptFile,
  inDatabase,
  options,
  outsideRepository,
  passphrase,
  query,
  required,
  run,
  say,
  sha256,
  stamp,
} from './lib.mjs';

const TABLES = [
  'customers.customers',
  'customers.assignments',
  'savings.packages',
  'savings.enrolments',
  'savings.cycles',
  'savings.collections',
  'savings.remittances',
  'savings.movements',
  'savings.reversals',
  'savings.target_goals',
  'ledger.accounts',
  'ledger.journal_entries',
  'ledger.journal_lines',
];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

run(() => {
  const found = options();
  const database = databaseName(found.database ?? MAIN_DATABASE);
  if (found['list-businesses']) {
    say(query(database, 'SELECT id, name, status FROM tenancy.merchants ORDER BY name').trim());
    return;
  }
  const business = required(found, 'business').toLowerCase();
  if (!UUID.test(business))
    throw new OperationError('--business must be the id of a business (see --list-businesses)');
  if (query(database, `SELECT 1 FROM tenancy.merchants WHERE id = '${business}'`).trim() !== '1')
    throw new OperationError('no business has that id');
  const folder = join(outsideRepository(required(found, 'out'), 'the export folder'), `export-${stamp()}`);
  const secret = passphrase();
  mkdirSync(folder, { recursive: true });

  const work = mkdtempSync(join(tmpdir(), 'ak-export-'));
  const index = [];
  try {
    for (const table of TABLES) {
      const csv = inDatabase([
        'psql',
        '-X',
        '-q',
        '-v',
        'ON_ERROR_STOP=1',
        '-U',
        ADMIN,
        '-d',
        database,
        '-c',
        'SET default_transaction_read_only = on',
        '-c',
        `COPY (SELECT * FROM ${table} WHERE merchant_id = '${business}' ORDER BY 1, 2) TO STDOUT WITH (FORMAT csv, HEADER)`,
      ]);
      const plain = join(work, `${table}.csv`);
      writeFileSync(plain, csv);
      const target = join(folder, `${table}.csv.enc`);
      encryptFile(plain, target, secret);
      // Rows are counted as lines after the header: a field holding a line break counts more than once.
      index.push(`${sha256(target)}  ${table}.csv.enc  lines=${csv.split('\n').filter(Boolean).length - 1}`);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  writeFileSync(join(folder, 'INDEX.sha256'), `${index.join('\n')}\n`);
  say(`export written: ${folder} (${TABLES.length} files)`);
});
