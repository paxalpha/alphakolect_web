// node --test infrastructure/server/check-env.test.mjs   (run in the Operations workflow)
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

// The ends of the TCP port range: what is a port, and what only looks like one.
const PORTS = ['1', '65535'];
const NOT_PORTS = ['0', '65536', '99999'];

test('PILOT_DB_PORT is a TCP port, 1 to 65535', () => {
  const stated = (port) => ({ ...good, PILOT_DB_PORT: port, DATABASE_URL: address('127.0.0.1', port) });
  for (const port of PORTS) assert.deepEqual(environmentProblems(stated(port)), [], port);
  for (const port of NOT_PORTS)
    assert.match(environmentProblems(stated(port)).join(), /PILOT_DB_PORT must be set/, port);
});

test('the secrets generator accepts a port from 1 to 65535 and no other', () => {
  const folder = mkdtempSync(join(tmpdir(), 'make-secrets-'));
  const run = (...args) =>
    spawnSync(process.execPath, [script('make-secrets.mjs'), ...args], { encoding: 'utf8' });
  try {
    for (const port of [...PORTS, ...NOT_PORTS]) {
      const made = run('database', '--out', join(folder, `${port}.env`), '--db-port', port);
      assert.equal(made.status, PORTS.includes(port) ? 0 : 1, `--db-port ${port}: ${made.stderr}`);
    }
    // The port copied into api.env is held to the same range, however the database file came to say it.
    for (const port of NOT_PORTS) {
      const database = join(folder, `edited-${port}.env`);
      const text = readFileSync(join(folder, '1.env'), 'utf8');
      writeFileSync(database, text.replace(/^PILOT_DB_PORT=.*$/m, `PILOT_DB_PORT=${port}`));
      const api = ['api', '--database-env', database, '--out', join(folder, `api-${port}.env`)];
      const made = run(...api, '--public-url', 'https://pilot.example.test');
      assert.equal(made.status, 1, `a database file with port ${port} was accepted`);
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('each background service gets its own database role and nothing of the others', () => {
  const folder = mkdtempSync(join(tmpdir(), 'make-services-'));
  const at = (name) => join(folder, name);
  const run = (...args) =>
    spawnSync(process.execPath, [script('make-secrets.mjs'), ...args], { encoding: 'utf8' });
  try {
    assert.equal(run('database', '--out', at('database.env')).status, 0);
    const database = parseEnv(readFileSync(at('database.env'), 'utf8'));
    writeFileSync(at('api.env'), 'NODE_ENV=production\n');
    for (const [kind, variable, role, password] of [
      ['jobs', 'CORE_JOBS_DATABASE_URL', 'alphakolect_core_jobs', database.DB_CORE_JOBS_PASSWORD],
      ['relay', 'PLATFORM_DATABASE_URL', 'alphakolect_platform', database.DB_PLATFORM_PASSWORD],
      ['worker', 'WORKER_DATABASE_URL', 'alphakolect_worker', database.DB_WORKER_PASSWORD],
    ]) {
      const made = run(
        kind,
        '--database-env',
        at('database.env'),
        '--api-env',
        at('api.env'),
        '--out',
        at(kind),
      );
      assert.equal(made.status, 0, made.stderr);
      assert.ok(!`${made.stdout}${made.stderr}`.includes(password), `${kind}: the password was printed`);
      const env = parseEnv(readFileSync(at(kind), 'utf8'));
      assert.equal(env[variable], `postgresql://${role}:${password}@127.0.0.1:15436/alphakolect`);
      assert.deepEqual(
        Object.keys(env).filter((name) => name.endsWith('DATABASE_URL')),
        [variable],
      );
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('the recovery file gets a new passphrase that is not printed, and is never overwritten', () => {
  const folder = mkdtempSync(join(tmpdir(), 'make-recovery-'));
  const run = (path) =>
    spawnSync(process.execPath, [script('make-secrets.mjs'), 'recovery', '--out', path], {
      encoding: 'utf8',
    });
  try {
    const [first, second] = [join(folder, 'one.env'), join(folder, 'two.env')];
    const made = run(first);
    assert.equal(made.status, 0, made.stderr);
    const { RECOVERY_CIPHER_PASS, ...store } = parseEnv(readFileSync(first, 'utf8'));
    assert.ok(RECOVERY_CIPHER_PASS.length >= 64);
    assert.ok(!`${made.stdout}${made.stderr}`.includes(RECOVERY_CIPHER_PASS), 'the passphrase was printed');
    // The store's own values are typed on the server: the generator invents none of them.
    assert.equal(store.RECOVERY_S3_KEY_SECRET, '');
    assert.equal(store.RECOVERY_S3_BUCKET, '');
    assert.equal(run(first).status, 1, 'a file was overwritten');
    assert.equal(run(second).status, 0);
    assert.notEqual(parseEnv(readFileSync(second, 'utf8')).RECOVERY_CIPHER_PASS, RECOVERY_CIPHER_PASS);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('a managed database is accepted only at its named address, over verified TLS, and never through a proxy', () => {
  const host = 'db.pilot.example.test';
  const managed = { ...good, PILOT_DB_HOST: host, PILOT_DB_PORT: '5432' };
  const verified = '?sslmode=verify-full&sslrootcert=/etc/alphakolect-pilot/db-ca.pem';
  assert.deepEqual(environmentProblems({ ...managed, DATABASE_URL: address(host, 5432, verified) }), []);
  const refused = [
    [address(host, 5432), /sslmode=verify-full/],
    [address(host, 5432, '?sslmode=require'), /sslmode=verify-full/],
    [address(host, 5432, '?sslmode=verify-full&sslmode=disable'), /sslmode=verify-full/],
    [address(host, 5432, '?sslmode=verify-full&uselibpqcompat=true'), /how TLS is checked/],
    [address('other.example.test', 5432, verified), /not at PILOT_DB_HOST/],
    [address('127.0.0.1', 5432, verified), /not at PILOT_DB_HOST/],
    [address(host, 6432, verified), /pooler's port/],
    [address(host, 5432, `${verified}&host=elsewhere`), /carries the parameter host/],
  ];
  for (const [url, why] of refused) {
    const problems = environmentProblems({ ...managed, DATABASE_URL: url }).join('\n');
    assert.match(problems, why, url);
    assert.ok(!problems.includes(PASSWORD), 'a password was repeated');
  }
  const proxy = 'app.proxy-abc123.eu-west-1.rds.example.test';
  const throughProxy = { ...managed, PILOT_DB_HOST: proxy, DATABASE_URL: address(proxy, 5432, verified) };
  assert.match(environmentProblems(throughProxy).join(), /names a pooler host/);
});
