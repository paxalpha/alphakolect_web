// Checks of the operations scripts that need no database: run in CI on Linux and Windows (.github/workflows/operations.yml).
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { ROOT, decryptFile, encryptFile, options, outsideRepository, run, say } from './lib.mjs';

run(() => {
  const work = mkdtempSync(join(tmpdir(), 'ak-selftest-'));
  try {
    const plain = join(work, 'plain.txt');
    writeFileSync(plain, 'Synthetic Customer A,1000\n');
    const secret = 'a synthetic passphrase of enough length 1';
    encryptFile(plain, join(work, 'sealed.enc'), secret);
    assert.ok(!readFileSync(join(work, 'sealed.enc')).includes('Synthetic Customer'));
    decryptFile(join(work, 'sealed.enc'), join(work, 'back.txt'), secret);
    assert.equal(readFileSync(join(work, 'back.txt'), 'utf8'), readFileSync(plain, 'utf8'));
    assert.throws(() => decryptFile(join(work, 'sealed.enc'), join(work, 'wrong.txt'), `${secret}2`));
    const changed = readFileSync(join(work, 'sealed.enc'));
    changed[40] ^= 1;
    writeFileSync(join(work, 'changed.enc'), changed);
    assert.throws(() => decryptFile(join(work, 'changed.enc'), join(work, 'changed.txt'), secret));
    assert.throws(() => outsideRepository(join(ROOT, 'backups'), 'the folder'));
    assert.throws(() => outsideRepository(ROOT, 'the folder'));
    assert.equal(outsideRepository(work, 'the folder'), work);
    assert.deepEqual(options(['--out', 'x', '--flag']), { out: 'x', flag: true });
    say('operations self-test passed');
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
