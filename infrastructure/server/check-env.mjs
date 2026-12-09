// Refuses a production configuration the pilot must not run with. It only reads, and never prints a value.
//
//   node infrastructure/server/check-env.mjs                        # the process's own environment (systemd ExecStartPre)
//   node infrastructure/server/check-env.mjs --env <api.env> [--database-env <database.env>]
//
// 1. HOST must be this machine's loopback: unset, the API listens on EVERY interface.
// 2. The database is reached DIRECTLY, never through a connection pooler. Tenant isolation was proven on direct
//    connections only (finding P-24); a pooler that shares sessions could carry one business's context to another.
//    PILOT_DB_PORT names the pilot database's own port, and every database address must use it.
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

const LOOPBACK = /^(127(\.\d{1,3}){3}|::1|\[::1\]|localhost)$/;
/** The ports connection poolers answer on by custom (PgBouncer, Supavisor). */
const POOLER_PORTS = new Set(['6432', '6543']);
/** Parameters that would move the connection elsewhere than the address shown, or announce a pooler. */
const REDIRECTS = ['host', 'hostaddr', 'port', 'pgbouncer'];
const DIRECT = 'the database must be reached directly, with no connection pooler';

/** A TCP port, written plainly: 1 to 65535. */
export const isPort = (value) => /^[1-9]\d{0,4}$/.test(value ?? '') && Number(value) <= 65535;

function databaseProblems(name, value, directPort) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return [`${name} is not a database address`];
  }
  const problems = [];
  if (/pooler|pgbouncer|pgcat|supavisor|odyssey/i.test(url.hostname))
    problems.push(`${name} names a pooler host: ${DIRECT}`);
  else if (!LOOPBACK.test(url.hostname))
    problems.push(`${name} is not on this machine's loopback: ${DIRECT}`);
  if (POOLER_PORTS.has(url.port)) problems.push(`${name} uses a pooler's port: ${DIRECT}`);
  else if (!url.port) problems.push(`${name} names no port: ${DIRECT}`);
  else if (directPort && url.port !== directPort)
    problems.push(`${name} does not use the database's own port ${directPort}: ${DIRECT}`);
  const moved = REDIRECTS.filter((parameter) => url.searchParams.has(parameter));
  if (moved.length > 0) problems.push(`${name} carries the parameter ${moved.join(', ')}: ${DIRECT}`);
  return problems;
}

/** What is wrong with this environment, as sentences; empty when nothing is. `directPort` is the database's own port. */
export function environmentProblems(env, databaseFilePort) {
  const problems = [];
  const directPort = env.PILOT_DB_PORT;
  if (!isPort(directPort)) problems.push("PILOT_DB_PORT must be set to the database's own port");
  else if (databaseFilePort && directPort !== databaseFilePort)
    problems.push('PILOT_DB_PORT differs from the one in the database file');
  if (env.NODE_ENV !== 'production') problems.push('NODE_ENV must be production');
  if (!env.HOST)
    problems.push('HOST is not set: the API would listen on every interface. Set HOST=127.0.0.1');
  else if (!LOOPBACK.test(env.HOST)) problems.push('HOST is not a loopback address. Set HOST=127.0.0.1');
  if (!env.DATABASE_URL) problems.push('DATABASE_URL is not set');
  for (const name of ['DATABASE_URL', 'WORKER_DATABASE_URL']) {
    if (env[name]) problems.push(...databaseProblems(name, env[name], directPort));
  }
  return problems;
}

/** The environment, and the database file's port to compare it with, from the files named. */
export function readEnvironment(apiEnv, databaseEnv) {
  const env = parseEnv(readFileSync(apiEnv, 'utf8'));
  const databaseFilePort = databaseEnv
    ? parseEnv(readFileSync(databaseEnv, 'utf8')).PILOT_DB_PORT
    : undefined;
  return { env, databaseFilePort };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const option = (name) => {
    const i = process.argv.indexOf(name);
    return i > 0 ? process.argv[i + 1] : undefined;
  };
  const file = option('--env');
  const { env, databaseFilePort } = file
    ? readEnvironment(file, option('--database-env'))
    : { env: process.env };
  const problems = environmentProblems(env, databaseFilePort);
  if (problems.length > 0) {
    process.stderr.write(`FAILED: this configuration must not run.\n${problems.join('\n')}\n`);
    process.exit(1);
  }
  process.stdout.write('configuration: loopback only, and a direct database connection\n');
}
