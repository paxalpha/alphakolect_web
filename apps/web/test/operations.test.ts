import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DENIED_PREFIXES, OPERATIONS } from '../src/api/operations';

const spec = JSON.parse(
  readFileSync(new URL('../../../packages/contracts/openapi/v1.json', import.meta.url), 'utf8'),
) as { paths: Record<string, Record<string, { operationId: string }>> };

const SOURCE = fileURLToPath(new URL('../src', import.meta.url));
const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? files(join(dir, entry.name)) : [join(dir, entry.name)],
  );
const sources = files(SOURCE)
  .filter((file) => !file.endsWith('operations.ts'))
  .map((file) => [file, readFileSync(file, 'utf8')] as const);

describe('the operations the web may call', () => {
  it.each(OPERATIONS)('%s %s exists in the contract as %s', (method, path, operationId) => {
    expect(spec.paths[path]?.[method]?.operationId).toBe(operationId);
  });

  it('lists every path the source calls', () => {
    const listed = new Set(OPERATIONS.map(([method, path]) => `${method} ${path}`));
    const called = sources.flatMap(([, text]) =>
      [...text.matchAll(/\.(GET|POST|PUT|PATCH|DELETE)\(\s*'([^']+)'/g)].map(
        (match) => `${match[1]!.toLowerCase()} ${match[2]}`,
      ),
    );
    expect(called.length).toBeGreaterThan(0);
    expect(called.filter((call) => !listed.has(call))).toEqual([]);
  });

  it('never mentions another audience, a webhook or a switched-off capability', () => {
    const found = sources.flatMap(([file, text]) =>
      DENIED_PREFIXES.filter((prefix) => text.includes(prefix)).map((prefix) => `${file}: ${prefix}`),
    );
    expect(found).toEqual([]);
    expect(
      OPERATIONS.filter(([, path]) => DENIED_PREFIXES.some((prefix) => path.startsWith(prefix))),
    ).toEqual([]);
  });
});
