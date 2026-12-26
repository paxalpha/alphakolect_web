// Every release states, for each database migration, whether the previous release can still run on the database after it
// (packages/db/prisma/migration-safety.txt, read by releases.sh). A migration without a statement fails here.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';

const prisma = new URL('../../packages/db/prisma/', import.meta.url);
const lines = readFileSync(new URL('migration-safety.txt', prisma), 'utf8')
  .split(/\r?\n/)
  .filter((line) => line.trim() && !line.startsWith('#'))
  .map((line) => line.trim().split(/\s+/));

test('every migration has one statement', () => {
  const stated = lines.map(([name]) => name);
  const folders = readdirSync(new URL('migrations/', prisma), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  assert.deepEqual(
    folders.filter((name) => !stated.includes(name)),
    [],
    'add a line to packages/db/prisma/migration-safety.txt for each of these',
  );
  assert.equal(new Set(stated).size, stated.length, 'a migration is stated twice');
});

test('each statement is safe, unsafe or first-release, and says why when it is not the first release', () => {
  for (const [name, verdict, ...why] of lines) {
    assert.ok(['safe', 'unsafe', 'first-release'].includes(verdict), `${name}: ${verdict}`);
    if (verdict !== 'first-release') assert.ok(why.length > 0, `${name}: say why it is ${verdict}`);
  }
});

test('no migration after the first release is passed off as part of it', () => {
  const late = lines.filter(([name, verdict]) => verdict === 'first-release' && name > '20261226000000');
  assert.deepEqual(late, []);
});
