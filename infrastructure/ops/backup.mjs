// Backs up the pilot database to an encrypted file outside the repository.
//
//   node infrastructure/ops/backup.mjs --out <folder> [--keep 35]
//
// Needs the compose PostgreSQL running, and ALPHAKOLECT_BACKUP_KEY_FILE naming the key file. It writes
// alphakolect-<time>.dump.enc and its .sha256, and removes older backups beyond --keep. Role passwords are not in a
// backup: a restore uses the roles the compose bootstrap makes.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import {
  ADMIN,
  MAIN_DATABASE,
  OperationError,
  SERVICE,
  compose,
  encryptFile,
  inDatabase,
  options,
  outsideRepository,
  passphrase,
  required,
  run,
  say,
  sha256,
  stamp,
} from './lib.mjs';

const NAME = /^alphakolect-\d{8}-\d{6}\.dump\.enc$/;

run(() => {
  const found = options();
  const folder = outsideRepository(required(found, 'out'), 'the backup folder');
  const keep = Number(found.keep ?? 35);
  if (!Number.isInteger(keep) || keep < 1)
    throw new OperationError('--keep must be a whole number of at least 1');
  const secret = passphrase();
  mkdirSync(folder, { recursive: true });

  const name = `alphakolect-${stamp()}.dump`;
  const inside = `/tmp/${name}`;
  const work = mkdtempSync(join(tmpdir(), 'ak-backup-'));
  const target = join(folder, `${name}.enc`);
  try {
    inDatabase(['pg_dump', '-U', ADMIN, '-d', MAIN_DATABASE, '--format=custom', '--file', inside]);
    // A dump that cannot be listed is not a backup.
    inDatabase(['pg_restore', '--list', inside]);
    compose(['cp', `${SERVICE}:${inside}`, join(work, name)]);
    if (statSync(join(work, name)).size === 0) throw new OperationError('the dump is empty');
    encryptFile(join(work, name), target, secret);
    writeFileSync(`${target}.sha256`, `${sha256(target)}  ${name}.enc\n`, { flag: 'wx' });
  } finally {
    rmSync(work, { recursive: true, force: true });
    inDatabase(['rm', '-f', inside]);
  }

  const older = readdirSync(folder)
    .filter((file) => NAME.test(file))
    .sort()
    .reverse()
    .slice(keep);
  for (const file of older) {
    rmSync(join(folder, file), { force: true });
    if (existsSync(join(folder, `${file}.sha256`))) rmSync(join(folder, `${file}.sha256`));
  }
  say(`backup written: ${target}`);
  say(`sha256: ${sha256(target)}`);
  say(`older backups removed: ${older.length}`);
  process.exitCode = 0;
});
