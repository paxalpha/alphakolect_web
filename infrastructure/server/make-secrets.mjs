// Writes the pilot server's secret files, so that nobody types, sees or sends a secret (docs/mvp/SERVER_DEPLOYMENT.md).
// It prints file names and counts only, never a value, and it never overwrites a file.
//
//   node infrastructure/server/make-secrets.mjs database --out /etc/alphakolect-pilot/database.env [--db-port 15436]
//        [--db-host <managed database's name> --db-ca <its certificate authority's file>]
//   node infrastructure/server/make-secrets.mjs api --database-env /etc/alphakolect-pilot/database.env \
//        --out /etc/alphakolect-pilot/api.env --public-url https://pilot.example.org
//   node infrastructure/server/make-secrets.mjs jobs|relay --database-env <database.env> --out <jobs.env|relay.env>
//   node infrastructure/server/make-secrets.mjs worker --database-env <database.env> --api-env <api.env> --out <worker.env>
//   node infrastructure/server/make-secrets.mjs recovery --out /etc/alphakolect-pilot/recovery.env
import { randomBytes, generateKeyPairSync } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import { isPort } from './check-env.mjs';

const PASSWORDS = [
  'POSTGRES_PASSWORD',
  'DB_MIGRATOR_PASSWORD',
  'DB_APP_PASSWORD',
  'DB_WORKER_PASSWORD',
  'DB_READONLY_PASSWORD',
  'DB_CORE_JOBS_PASSWORD',
  'DB_PLATFORM_PASSWORD',
];
const here = (name) => fileURLToPath(new URL(name, import.meta.url));
const secret = () => randomBytes(24).toString('base64url');

function fail(message) {
  process.stderr.write(`FAILED: ${message}\n`);
  process.exit(1);
}

function options(argv) {
  const found = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!argv[i].startsWith('--') || argv[i + 1] === undefined) fail(`unexpected argument: ${argv[i]}`);
    found[argv[i].slice(2)] = argv[i + 1];
  }
  return found;
}

function create(path, text) {
  if (existsSync(path)) fail(`${path} already exists; it is never overwritten`);
  writeFileSync(path, text, { flag: 'wx', mode: 0o600 });
}

/** Replaces the value of NAME= in the template, leaving every other line (comments included) as it is. */
function fill(template, values) {
  const used = new Set();
  const text = template
    .split('\n')
    .map((line) => {
      const match = /^([A-Z0-9_]+)=/.exec(line);
      if (match && Object.hasOwn(values, match[1])) {
        used.add(match[1]);
        return `${match[1]}=${values[match[1]]}`;
      }
      return line;
    })
    .join('\n');
  const missing = Object.keys(values).filter((name) => !used.has(name));
  if (missing.length > 0) fail(`the template has no line for ${missing.join(', ')}`);
  return text;
}

const [kind, ...rest] = process.argv.slice(2);
const found = options(rest);
if (!found.out) fail('--out <file> is required');
const dbPort = found['db-port'] ?? '15436';
if (!isPort(dbPort)) fail('--db-port must be a port number, 1 to 65535');

/** The background services, each with its own database role. */
const SERVICES = {
  jobs: ['CORE_JOBS_DATABASE_URL', 'alphakolect_core_jobs', 'DB_CORE_JOBS_PASSWORD'],
  relay: ['PLATFORM_DATABASE_URL', 'alphakolect_platform', 'DB_PLATFORM_PASSWORD'],
  worker: ['WORKER_DATABASE_URL', 'alphakolect_worker', 'DB_WORKER_PASSWORD'],
};

function databaseFile(path) {
  const database = Object.fromEntries(
    readFileSync(path, 'utf8')
      .split('\n')
      .map((line) => /^([A-Z0-9_]+)=(.*)$/.exec(line))
      .filter(Boolean)
      .map((m) => [m[1], m[2]]),
  );
  if (!isPort(database.PILOT_DB_PORT)) fail('the database file has no PILOT_DB_PORT between 1 and 65535');
  return database;
}

function address(database, role, passwordName) {
  if (!database[passwordName]) fail(`the database file has no ${passwordName}`);
  const host = database.PILOT_DB_HOST;
  // A managed database: its own name, and TLS that checks the certificate against its authority.
  const tls = host ? `?sslmode=verify-full&sslrootcert=${database.PILOT_DB_CA}` : '';
  return `postgresql://${role}:${database[passwordName]}@${host || '127.0.0.1'}:${database.PILOT_DB_PORT}/alphakolect${tls}`;
}

if (kind === 'database') {
  const values = { ...Object.fromEntries(PASSWORDS.map((name) => [name, secret()])), PILOT_DB_PORT: dbPort };
  if (found['db-host'] || found['db-ca']) {
    if (!found['db-host'] || !found['db-ca']) fail('--db-host and --db-ca go together');
    if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(found['db-host'])) fail('--db-host must be a host name');
    if (!/^\/[A-Za-z0-9._/-]+$/.test(found['db-ca']) || !existsSync(found['db-ca']))
      fail('--db-ca must be the full path of a file that exists, with no spaces');
    Object.assign(values, { PILOT_DB_HOST: found['db-host'], PILOT_DB_CA: found['db-ca'] });
  }
  create(found.out, fill(readFileSync(here('database.env.example'), 'utf8'), values));
  process.stdout.write(`wrote ${found.out}: ${PASSWORDS.length} passwords, mode 600\n`);
} else if (kind === 'api') {
  if (!found['database-env'] || !found['public-url']) fail('--database-env and --public-url are required');
  const database = databaseFile(found['database-env']);
  const databaseUrl = address(database, 'alphakolect_app', 'DB_APP_PASSWORD');
  let origin;
  try {
    origin = new URL(found['public-url']);
  } catch {
    fail('--public-url must be an address such as https://pilot.example.org');
  }
  if (origin.protocol !== 'https:' || origin.origin !== found['public-url'])
    fail('--public-url must be an https:// origin with no path and no trailing slash');
  const jwk = generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' });
  const values = {
    DATABASE_URL: databaseUrl,
    PILOT_DB_PORT: database.PILOT_DB_PORT,
    PILOT_DB_HOST: database.PILOT_DB_HOST ?? '',
    AUTH_SIGNING_JWK: `'${JSON.stringify({ ...jwk, kid: `pilot-${new Date().toISOString().slice(0, 10)}` })}'`,
    MFA_ENCRYPTION_KEY: `pilot-1:${randomBytes(32).toString('base64')}`,
    WEB_ORIGINS: origin.origin,
    WEB_APP_URL: origin.origin,
  };
  create(found.out, fill(readFileSync(here('api.env.example'), 'utf8'), values));
  process.stdout.write(
    `wrote ${found.out}: database address, signing key, MFA key and web address; mode 600. SMTP_URL and MAIL_FROM are still empty.\n`,
  );
} else if (kind === 'recovery') {
  const values = { RECOVERY_CIPHER_PASS: randomBytes(48).toString('base64url') };
  create(found.out, fill(readFileSync(here('recovery.env.example'), 'utf8'), values));
  process.stdout.write(
    `wrote ${found.out}: the backup encryption passphrase, mode 600. Copy it off this server; the store's values are still empty.\n`,
  );
} else if (Object.hasOwn(SERVICES, kind)) {
  const [variable, role, passwordName] = SERVICES[kind];
  if (!found['database-env']) fail('--database-env is required');
  const url = address(databaseFile(found['database-env']), role, passwordName);
  if (kind === 'worker') {
    // The payments worker reads the API's settings too, and its own role's address, which api.env must not hold.
    if (!found['api-env']) fail('--api-env is required');
    create(found.out, `${readFileSync(found['api-env'], 'utf8')}\n${variable}=${url}\n`);
  } else {
    create(found.out, fill(readFileSync(here(`${kind}.env.example`), 'utf8'), { [variable]: url }));
  }
  process.stdout.write(`wrote ${found.out}: the ${role} database address, mode 600\n`);
} else {
  fail('the first argument is "database", "api", "recovery", "jobs", "relay" or "worker"');
}
