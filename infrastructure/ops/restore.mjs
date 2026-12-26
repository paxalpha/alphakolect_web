// Restores an encrypted backup into an EMPTY database of the compose PostgreSQL. It never overwrites data.
//
//   node infrastructure/ops/restore.mjs --file <backup.dump.enc> [--database alphakolect_restore]
//
// A rehearsal restores into alphakolect_restore, beside the working database. After a lost disk, start a fresh compose
// volume (which creates the roles and an empty alphakolect) and restore with --database alphakolect.
// On a managed database (ALPHAKOLECT_DATABASE_URL) the database must already exist, made and set up by the
// administrator (docs/operations/MANAGED_DATABASE.md): the migrator may not create one.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import {
  ADMIN,
  OperationError,
  SERVICE,
  compose,
  databaseName,
  decryptFile,
  inDatabase,
  isManaged,
  options,
  passphrase,
  query,
  required,
  run,
  say,
  sha256,
} from './lib.mjs';

run(() => {
  const found = options();
  const file = required(found, 'file');
  const database = databaseName(found.database ?? 'alphakolect_restore');
  if (!existsSync(file)) throw new OperationError('the backup file does not exist');
  if (!existsSync(`${file}.sha256`))
    throw new OperationError('the .sha256 file beside the backup is missing');
  const expected = readFileSync(`${file}.sha256`, 'utf8').split(/\s+/)[0];
  if (sha256(file) !== expected)
    throw new OperationError(`the checksum of ${basename(file)} does not match: do not restore it`);
  const secret = passphrase();

  // A managed database is asked from one the role may connect to.
  const from = isManaged ? 'alphakolect' : 'postgres';
  const exists = query(from, `SELECT 1 FROM pg_database WHERE datname = '${database}'`).trim() === '1';
  if (isManaged && !exists)
    throw new OperationError(`database ${database} does not exist: the administrator creates it first`);
  if (exists) {
    const tables = query(
      database,
      `SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relkind IN ('r', 'p') AND n.nspname NOT IN ('pg_catalog', 'information_schema')`,
    ).trim();
    if (tables !== '0')
      throw new OperationError(`database ${database} is not empty (${tables} tables): nothing was changed`);
  }

  const inside = `/tmp/restore-${randomBytes(6).toString('hex')}.dump`;
  const work = mkdtempSync(join(tmpdir(), 'ak-restore-'));
  try {
    const plain = join(work, 'restore.dump');
    decryptFile(file, plain, secret);
    compose(['cp', plain, `${SERVICE}:${inside}`]);
    if (!exists) inDatabase(['createdb', '-U', ADMIN, database]);
    inDatabase([
      'pg_restore',
      '-U',
      ADMIN,
      '-d',
      database,
      '--exit-on-error',
      '--single-transaction',
      inside,
    ]);
    // Database-level privileges are not part of a dump of one database: apply them as a new database gets them.
    // (A managed one had them applied by the administrator when it was made.)
    if (!isManaged) inDatabase([
      'psql',
      '-X',
      '-q',
      '-v',
      'ON_ERROR_STOP=1',
      '-U',
      ADMIN,
      '-d',
      database,
      '-f',
      '/alphakolect/bootstrap/database.sql',
    ]);
  } finally {
    rmSync(work, { recursive: true, force: true });
    // The container copy belongs to root after `compose cp`.
    compose(['exec', '-T', '--user', 'root', SERVICE, 'rm', '-f', inside]);
  }
  say(`restored into database ${database}`);
});
