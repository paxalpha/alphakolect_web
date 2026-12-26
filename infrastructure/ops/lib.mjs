// Shared by the pilot's operations scripts (docs/mvp/OPERATIONS_RUNBOOK.md). They run on the pilot machine and in CI, against
// the one PostgreSQL service of infrastructure/compose.yaml. They never print a password, a key or a row of data.
import { spawnSync } from 'node:child_process';
import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from 'node:crypto';
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import process from 'node:process';
import { Buffer } from 'node:buffer';
import { fileURLToPath } from 'node:url';
import { libpqEnvironment } from '../server/pg-env.mjs';

export const ROOT = fileURLToPath(new URL('../..', import.meta.url));
/** The pilot machine uses compose.yaml; the server pack names its own file (infrastructure/server/compose.yaml). */
export const COMPOSE_FILE = process.env.ALPHAKOLECT_COMPOSE_FILE
  ? resolve(process.env.ALPHAKOLECT_COMPOSE_FILE)
  : join(ROOT, 'infrastructure', 'compose.yaml');
export const SERVICE = 'postgres';
/**
 * A managed database instead of the compose one: its address, as the MIGRATOR role (which owns every table, and no
 * table forces row security on its owner, so a dump is whole without any superuser). The programs then run on this
 * machine, and the password reaches them through the environment, never an argument.
 */
const MANAGED = process.env.ALPHAKOLECT_DATABASE_URL
  ? libpqEnvironment(process.env.ALPHAKOLECT_DATABASE_URL)
  : null;
export const isManaged = MANAGED !== null;
/** The compose superuser (over the local socket, so no password is passed), or the managed database's migrator. */
export const ADMIN = MANAGED?.PGUSER ?? 'alphakolect';
export const MAIN_DATABASE = 'alphakolect';
export const KEY_FILE_VARIABLE = 'ALPHAKOLECT_BACKUP_KEY_FILE';

export class OperationError extends Error {}

export function run(main) {
  Promise.resolve()
    .then(main)
    .catch((err) => {
      const message = err instanceof OperationError ? err.message : String(err?.stack ?? err);
      process.stderr.write(`FAILED: ${message}\n`);
      process.exitCode = 1;
    });
}

export const say = (line) => process.stdout.write(`${line}\n`);

/** `--name value` pairs and `--flag` switches. */
export function options(argv = process.argv.slice(2)) {
  const found = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (!argv[i].startsWith('--')) throw new OperationError(`unexpected argument: ${argv[i]}`);
    const name = argv[i].slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) found[name] = true;
    else {
      found[name] = next;
      i += 1;
    }
  }
  return found;
}

export function required(found, name) {
  if (typeof found[name] !== 'string') throw new OperationError(`--${name} <value> is required`);
  return found[name];
}

/** The server's compose file takes its passwords from a file kept outside the repository. */
const ENV_FILE = process.env.ALPHAKOLECT_COMPOSE_ENV_FILE
  ? ['--env-file', resolve(process.env.ALPHAKOLECT_COMPOSE_ENV_FILE)]
  : [];

/** The same requests, for a database that is not in a container: copies are local, commands run here. */
function local(args) {
  if (args[0] === 'cp') {
    const path = (name) => name.replace(`${SERVICE}:`, '');
    copyFileSync(path(args[1]), path(args[2]));
    return '';
  }
  if (args[0] !== 'exec') throw new OperationError(`a managed database has no "compose ${args[0]}"`);
  const [command, ...rest] = args.slice(args.indexOf(SERVICE) + 1);
  const result = spawnSync(command, rest, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, ...MANAGED },
  });
  if (result.error) throw new OperationError(`${command} could not be run: ${result.error.message}`);
  if (result.status !== 0) throw new OperationError(`${command} failed:\n${result.stderr}`);
  return result.stdout;
}

export function compose(args) {
  if (MANAGED) return local(args);
  const result = spawnSync('docker', ['compose', ...ENV_FILE, '-f', COMPOSE_FILE, ...args], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) throw new OperationError(`docker could not be run: ${result.error.message}`);
  if (result.status !== 0)
    throw new OperationError(`docker compose ${args.slice(0, 4).join(' ')} failed:\n${result.stderr}`);
  return result.stdout;
}

export const inDatabase = (args) => compose(['exec', '-T', SERVICE, ...args]);

export function query(database, sql) {
  return inDatabase([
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
    '-c',
    sql,
  ]);
}

export function databaseName(name) {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(name)) throw new OperationError('the database name is not valid');
  return name;
}

/** Backups, exports and keys must never sit inside the repository, where they could be committed. */
export function outsideRepository(path, what) {
  const full = resolve(path);
  const from = relative(resolve(ROOT), full);
  if (from === '' || (!from.startsWith('..') && !isAbsolute(from)))
    throw new OperationError(`${what} must be outside the repository: ${full}`);
  return full;
}

/** The passphrase comes from a file named by an environment variable: never an argument, never the repository. */
export function passphrase() {
  const file = process.env[KEY_FILE_VARIABLE];
  if (!file)
    throw new OperationError(`set ${KEY_FILE_VARIABLE} to the path of the key file (outside the repository)`);
  const path = outsideRepository(file, 'the key file');
  if (!existsSync(path)) throw new OperationError('the key file named does not exist');
  const value = readFileSync(path, 'utf8').trim();
  if (value.length < 32) throw new OperationError('the key file must hold at least 32 characters');
  return value;
}

const MAGIC = Buffer.from('AKB1');

/** AES-256-GCM with a key derived by scrypt: AKB1 | salt 16 | iv 12 | ciphertext | tag 16. */
export function encryptFile(source, target, secret) {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', scryptSync(secret, salt, 32), iv);
  const body = Buffer.concat([cipher.update(readFileSync(source)), cipher.final()]);
  writeFileSync(target, Buffer.concat([MAGIC, salt, iv, body, cipher.getAuthTag()]), { flag: 'wx' });
}

export function decryptFile(source, target, secret) {
  const data = readFileSync(source);
  if (data.length < 48 || !data.subarray(0, 4).equals(MAGIC))
    throw new OperationError('this is not an encrypted AlphaKolect file');
  const salt = data.subarray(4, 20);
  const decipher = createDecipheriv('aes-256-gcm', scryptSync(secret, salt, 32), data.subarray(20, 32));
  decipher.setAuthTag(data.subarray(data.length - 16));
  let plain;
  try {
    plain = Buffer.concat([decipher.update(data.subarray(32, data.length - 16)), decipher.final()]);
  } catch {
    throw new OperationError('the file could not be decrypted: wrong key, or the file was changed');
  }
  writeFileSync(target, plain, { flag: 'wx' });
}

export const sha256 = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');

export function stamp(now = new Date()) {
  return now.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
}
