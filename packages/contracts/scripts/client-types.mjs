// Generates src/generated/v1.ts from openapi/v1.json. The generator empties its output file before filling it, while
// `pnpm -r` has several packages generate and read it at the same moment, so one could read it half-written. It writes
// to a file of its own here, which then takes the place of the other in one step.
import { execFileSync } from 'node:child_process';
import { renameSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = fileURLToPath(new URL('../bin/cli.js', import.meta.resolve('openapi-typescript')));
const own = `src/generated/v1.${process.pid}.tmp`;
try {
  execFileSync(process.execPath, [cli, 'openapi/v1.json', '--output', own], { cwd: root, stdio: 'inherit' });
  renameSync(new URL(`../${own}`, import.meta.url), new URL('../src/generated/v1.ts', import.meta.url));
} finally {
  rmSync(new URL(`../${own}`, import.meta.url), { force: true });
}
