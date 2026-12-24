import { readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { AGENT_OPERATIONS, DENIED_PREFIXES, OPERATIONS, PLATFORM_OPERATIONS } from '../src/api/operations';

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

const listedOperations = [...OPERATIONS, ...AGENT_OPERATIONS, ...PLATFORM_OPERATIONS];
const platformPaths = new Set<string>(PLATFORM_OPERATIONS.map(([, path]) => path));

describe('the operations the web may call', () => {
  it.each(listedOperations)('%s %s exists in the contract as %s', (method, path, operationId) => {
    expect(spec.paths[path]?.[method]?.operationId).toBe(operationId);
  });

  it('lists every path the source calls', () => {
    const listed = new Set(listedOperations.map(([method, path]) => `${method} ${path}`));
    const called = sources.flatMap(([, text]) =>
      [...text.matchAll(/\.(GET|POST|PUT|PATCH|DELETE)\(\s*'([^']+)'/g)].map(
        (match) => `${match[1]!.toLowerCase()} ${match[2]}`,
      ),
    );
    expect(called.length).toBeGreaterThan(0);
    expect(called.filter((call) => !listed.has(call))).toEqual([]);
  });

  it('never mentions another audience, a webhook or a switched-off capability', () => {
    // The agent's own screens are the one place the agent audience is named (below).
    const allowed = (file: string, prefix: string) =>
      (inAgentFolder(file) && AGENT_PREFIXES.includes(prefix)) ||
      (prefix === '/v1/platform/' && file.startsWith(join(SOURCE, 'platform') + sep));
    const found = sources.flatMap(([file, text]) =>
      DENIED_PREFIXES.filter((prefix) => text.includes(prefix) && !allowed(file, prefix)).map(
        (prefix) => `${file}: ${prefix}`,
      ),
    );
    expect(found).toEqual([]);
    expect(
      OPERATIONS.filter(([, path]) => DENIED_PREFIXES.some((prefix) => path.startsWith(prefix))),
    ).toEqual([]);
  });

  it('limits the platform console to exact, approved routes, and no payment route but the four manual billing ones', () => {
    for (const [, source] of sources) {
      for (const [, path] of source.matchAll(/['"`](\/v1\/platform\/[^'"`\s]+)['"`]/g)) {
        expect(platformPaths.has(path!)).toBe(true);
      }
    }
    // Provider and wallet routes stay out of the console. These four are records of payments made outside the app,
    // decided by people: they move no money. Exactly these, so a fifth, a changed or a missing one fails here.
    expect(PLATFORM_OPERATIONS.filter(([, path]) => /\/(wallet|payments)(\/|$)/.test(path))).toEqual([
      ['get', '/v1/platform/billing/payments', 'listBillingPayments'],
      ['post', '/v1/platform/billing/payments', 'recordBillingPayment'],
      ['post', '/v1/platform/billing/payments/{paymentId}/confirm', 'confirmBillingPayment'],
      ['post', '/v1/platform/billing/payments/{paymentId}/reject', 'rejectBillingPayment'],
    ]);
  });
});

// The agent screens hold a bearer token in the page's memory, which no other screen may do.
const AGENT_PREFIXES: readonly string[] = ['/v1/agent/', '/v1/auth/agent/'];
const inAgentFolder = (file: string) => file.startsWith(join(SOURCE, 'agent'));

describe('the agent screens, which are the only ones that send a bearer token', () => {
  it('are the only source that names an agent operation', () => {
    const naming = sources
      .filter(([, text]) => AGENT_PREFIXES.some((prefix) => text.includes(prefix)))
      .map(([file]) => file);
    expect(naming.length).toBeGreaterThan(0);
    expect(naming.filter((file) => !inAgentFolder(file))).toEqual([]);
  });

  it('call only the agent operations that are listed', () => {
    const called = sources
      .filter(([file]) => inAgentFolder(file))
      .flatMap(([, text]) => [...text.matchAll(/'(\/v1\/[^']+)'/g)].map((match) => match[1]!));
    const allowed = new Set([...AGENT_OPERATIONS.map(([, path]) => path), '/v1/auth/logout']);
    expect(called.filter((path) => !allowed.has(path))).toEqual([]);
  });

  it('send the Authorization header from one file only', () => {
    const naming = sources
      .filter(([, text]) => /['"`]Authorization['"`]/.test(text))
      .map(([file]) =>
        file
          .slice(SOURCE.length + 1)
          .split(sep)
          .join('/'),
      );
    expect(naming).toEqual(['agent/agent-client.ts']);
  });

  it('never use the cookie client, and the rest of the app never imports them', () => {
    const imports = (text: string) => [...text.matchAll(/from '([^']+)'/g)].map((match) => match[1]!);
    for (const [file, text] of sources) {
      const from = imports(text);
      if (inAgentFolder(file))
        expect(
          from.filter((path) => /\/api\/client$/.test(path)),
          file,
        ).toEqual([]);
      else if (!file.includes(join(SOURCE, 'app', 'agent')))
        expect(
          from.filter((path) => /\/agent\//.test(path)),
          file,
        ).toEqual([]);
    }
  });
});
