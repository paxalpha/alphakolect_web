// node --test infrastructure/server/check-env.test.mjs   (run in the Operations workflow)
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { environmentProblems } from './check-env.mjs';

const PASSWORD = 'x'.repeat(8);
const address = (host, port, query = '') =>
  `postgresql://role:${PASSWORD}@${host}:${port}/alphakolect${query}`;
const good = {
  NODE_ENV: 'production',
  HOST: '127.0.0.1',
  PILOT_DB_PORT: '15436',
  DATABASE_URL: address('127.0.0.1', 15436),
};

test('the pack as written passes', () => {
  assert.deepEqual(environmentProblems(good, '15436'), []);
  for (const HOST of ['::1', 'localhost', '127.0.0.2'])
    assert.deepEqual(environmentProblems({ ...good, HOST }), [], HOST);
});

test('HOST unset, empty or open to the network is refused', () => {
  const without = { ...good };
  delete without.HOST;
  assert.match(environmentProblems(without).join(), /HOST is not set/);
  assert.match(environmentProblems({ ...good, HOST: '' }).join(), /HOST is not set/);
  for (const HOST of ['0.0.0.0', '::', '10.0.0.5', '192.168.1.2', 'example.test'])
    assert.match(environmentProblems({ ...good, HOST }).join(), /HOST is not a loopback address/, HOST);
});

test('a pooler by port, host or parameter is refused, and no password is repeated', () => {
  const refused = [
    address('127.0.0.1', 6432),
    address('127.0.0.1', 6543),
    address('pgbouncer', 5432),
    address('db.pooler.example.test', 5432),
    address('10.0.0.9', 15436),
    address('127.0.0.1', 15436, '?host=pgbouncer'),
    address('127.0.0.1', 15436, '?pgbouncer=true'),
    address('127.0.0.1', 15436, '?port=6432'),
  ];
  for (const url of refused) {
    for (const name of ['DATABASE_URL', 'WORKER_DATABASE_URL']) {
      const problems = environmentProblems({ ...good, [name]: url }).join('\n');
      assert.match(problems, /no connection pooler/, url);
      assert.ok(!problems.includes(PASSWORD), 'a password was repeated');
    }
  }
});

test("only the database's own port is direct, and the port must be stated", () => {
  const other = { ...good, DATABASE_URL: address('127.0.0.1', 15999) };
  assert.match(environmentProblems(other).join(), /does not use the database's own port 15436/);
  for (const PILOT_DB_PORT of [undefined, '', 'none'])
    assert.match(environmentProblems({ ...good, PILOT_DB_PORT }).join(), /PILOT_DB_PORT must be set/);
});

test("the release check refuses a port that differs from the database file's", () => {
  assert.match(environmentProblems(good, '15437').join(), /differs from the one in the database file/);
});

test('a missing database address or a development configuration is refused', () => {
  assert.match(environmentProblems({ ...good, DATABASE_URL: '' }).join(), /DATABASE_URL is not set/);
  assert.match(
    environmentProblems({ ...good, NODE_ENV: 'development' }).join(),
    /NODE_ENV must be production/,
  );
});

const script = (name) => fileURLToPath(new URL(name, import.meta.url));

/** What systemd does before a start: `node check-env.mjs`, with api.env as the environment and nothing else. */
const preStart = (env) => spawnSync(process.execPath, [script('check-env.mjs')], { env, encoding: 'utf8' });

/** The api.env the secrets generator writes beside a database.env on the pilot's port. */
function generatedApiEnv() {
  const folder = mkdtempSync(join(tmpdir(), 'check-env-'));
  try {
    const database = join(folder, 'database.env');
    const api = join(folder, 'api.env');
    for (const args of [
      ['database', '--out', database],
      ['api', '--database-env', database, '--out', api, '--public-url', 'https://pilot.example.test'],
    ]) {
      const made = spawnSync(process.execPath, [script('make-secrets.mjs'), ...args], { encoding: 'utf8' });
      assert.equal(made.status, 0, made.stderr);
    }
    return parseEnv(readFileSync(api, 'utf8'));
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

test('before a start, only the port of the pilot database is accepted', () => {
  const env = generatedApiEnv();
  const started = preStart(env);
  assert.equal(started.status, 0, started.stderr);

  // Another PostgreSQL on this machine, on a port that no pooler uses.
  const elsewhere = env.DATABASE_URL.replace(':15436/', ':5433/');
  assert.notEqual(elsewhere, env.DATABASE_URL);
  for (const name of ['DATABASE_URL', 'WORKER_DATABASE_URL']) {
    const refused = preStart({ ...env, [name]: elsewhere });
    assert.equal(refused.status, 1, `${name} on port 5433 was accepted`);
    assert.match(refused.stderr, new RegExp(`${name} does not use the database's own port 15436`));
    assert.ok(!refused.stderr.includes(new URL(elsewhere).password), 'a password was repeated');
  }
});
