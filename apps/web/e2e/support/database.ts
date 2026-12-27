import { spawn } from 'node:child_process';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// What a browser test needs from outside the app: the database owner's statements (to make a person no screen can
// make yet, and to release the relay as an operator does), and the built relay process itself.

const compose = fileURLToPath(new URL('../../../../infrastructure/compose.yaml', import.meta.url));
const apiDir = fileURLToPath(new URL('../../../api', import.meta.url));

export function sql(statements: string) {
  execFileSync(
    'docker',
    [
      'compose',
      '-f',
      compose,
      'exec',
      '-T',
      'postgres',
      'sh',
      '-c',
      'psql -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"',
    ],
    { input: statements, encoding: 'utf8', timeout: 60_000 },
  );
}

export const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;

/** Loans and investments switched on for this owner's business, as an operator does: both are off until then. */
export function switchOnProducts(ownerEmail: string) {
  sql(`SELECT tenancy.set_product_access(mm.merchant_id, product, true, 'browser test', 'browser test')
         FROM tenancy.merchant_memberships mm
         JOIN identity.identities i ON i.id = mm.identity_id,
              unnest(ARRAY['loans', 'investments']) AS product
        WHERE mm.kind = 'owner' AND i.email = ${quote(ownerEmail)};`);
}

/** A person who signs in with an existing person's password: a copy of the stored hash, never the password. */
export const identityLike = (email: string, as: string) =>
  `INSERT INTO identity.identities (email, email_verified_at, password_hash)
   SELECT ${quote(email)}, now(), password_hash FROM identity.identities WHERE email = ${quote(as)}`;

export const releaseRelay = () => sql('SELECT jobs.relay_release((SELECT epoch FROM jobs.relay_state));');

/** The relay as it runs on a server: the built process, with its own database role and nothing else. */
export function startRelay() {
  const password = process.env.DB_PLATFORM_PASSWORD;
  if (!password) throw new Error('DB_PLATFORM_PASSWORD is not set');
  const child = spawn(process.execPath, ['dist/relay-worker.js'], {
    cwd: apiDir,
    env: {
      NODE_ENV: 'production',
      PATH: process.env.PATH ?? '',
      PLATFORM_DATABASE_URL: `postgresql://alphakolect_platform:${encodeURIComponent(password)}@127.0.0.1:5436/alphakolect`,
      RELAY_PASS_SECONDS: '1',
    },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  return () => {
    child.kill('SIGTERM');
  };
}

/** The scheduler as it runs on a server: the built process, with its own database role and nothing else. */
export function startScheduler() {
  const password = process.env.DB_CORE_JOBS_PASSWORD;
  if (!password) throw new Error('DB_CORE_JOBS_PASSWORD is not set');
  const child = spawn(process.execPath, ['dist/jobs-worker.js'], {
    cwd: apiDir,
    env: {
      NODE_ENV: 'production',
      PATH: process.env.PATH ?? '',
      CORE_JOBS_DATABASE_URL: `postgresql://alphakolect_core_jobs:${encodeURIComponent(password)}@127.0.0.1:5436/alphakolect`,
      JOBS_PASS_SECONDS: '1',
    },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  return () => {
    child.kill('SIGTERM');
  };
}
