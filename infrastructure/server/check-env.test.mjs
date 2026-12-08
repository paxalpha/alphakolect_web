// node --test infrastructure/server/check-env.test.mjs   (run in the Operations workflow)
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { environmentProblems } from './check-env.mjs';

const PASSWORD = 'x'.repeat(8);
const address = (host, port, query = '') =>
  `postgresql://role:${PASSWORD}@${host}:${port}/alphakolect${query}`;
const good = { NODE_ENV: 'production', HOST: '127.0.0.1', DATABASE_URL: address('127.0.0.1', 15436) };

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

test("with the database file, only the database's own port is direct", () => {
  const other = { ...good, DATABASE_URL: address('127.0.0.1', 15999) };
  assert.deepEqual(environmentProblems(other), []);
  assert.match(environmentProblems(other, '15436').join(), /does not use the database's own port 15436/);
});

test('a missing database address or a development configuration is refused', () => {
  assert.match(environmentProblems({ ...good, DATABASE_URL: '' }).join(), /DATABASE_URL is not set/);
  assert.match(
    environmentProblems({ ...good, NODE_ENV: 'development' }).join(),
    /NODE_ENV must be production/,
  );
});
