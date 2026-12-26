import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  errorCodes,
  exchanges,
  fences,
  find,
  fingerprintOf,
  guide,
  messages,
  shown,
} from '../scripts/mobile-guide.js';
import { forApps } from '../scripts/mobile-contract.js';
import type { EndpointContract } from '../src/index.js';

// docs/api/MOBILE_GUIDE.md is handed to the developer of the phone apps (TARGET_ARCHITECTURE OPEN-16). Every request
// and answer it shows is checked here against the contract, every operation made for the apps must be shown, and a
// change to the shape or error codes of anything shown needs a row in its "what changed" table.

/** The keys of `sent` that the schema did not keep: fields the contract does not have. */
function unknownFields(sent: unknown, kept: unknown, at: string): string[] {
  if (Array.isArray(sent)) {
    return sent.flatMap((v, i) => unknownFields(v, (kept as unknown[])[i], `${at}.${i}`));
  }
  if (sent === null || typeof sent !== 'object') return [];
  const known = kept as Record<string, unknown>;
  return Object.entries(sent).flatMap(([k, v]) =>
    k in known ? unknownFields(v, known[k], `${at}.${k}`) : [`${at}.${k}`],
  );
}

function check(schema: z.ZodType, value: unknown, what: string): void {
  const result = schema.safeParse(value);
  expect(result.success ? [] : result.error.issues, what).toEqual([]);
  expect(unknownFields(value, result.data, what), `${what}: not in the contract`).toEqual([]);
}

const secured = (e: EndpointContract) => e.security?.includes('bearer') ?? false;

describe('the mobile guide', () => {
  it('has no example that goes unchecked', () => {
    // Commands may be shown; a request or an answer is shown only as `http`, so it cannot slip past the checks.
    expect(fences.filter((m) => m[1] !== 'http' && (m[1] !== 'bash' || m[2]!.includes('{"')))).toEqual([]);
    expect(guide.split('```').length - 1).toBe(fences.length * 2);
    expect(messages[0]?.kind).toBe('request');
    const answered = new Set(exchanges.map((e) => e.request));
    expect(messages.filter((m) => m.kind === 'request' && !answered.has(m)).map((m) => m.line)).toEqual([]);
  });

  it('sends only what the contract accepts', () => {
    for (const { request } of exchanges) {
      const { endpoint, params } = find(request.method, request.path);
      const what = request.line;
      const declared = endpoint.request ?? {};

      expect(request.headers.authorization?.startsWith('Bearer ') ?? false, what).toBe(secured(endpoint));
      expect(endpoint.security === undefined || secured(endpoint), `${what}: open to the apps`).toBe(true);

      const headerNames = Object.keys(declared.headers?.shape ?? {});
      const others = Object.keys(request.headers).filter(
        (h) => !['authorization', 'content-type', ...headerNames].includes(h),
      );
      expect(others, `${what}: headers the contract does not have`).toEqual([]);
      if (declared.headers) {
        check(
          declared.headers,
          Object.fromEntries(headerNames.map((h) => [h, request.headers[h]])),
          `${what} headers`,
        );
      }

      const query = Object.fromEntries(new URLSearchParams(request.path.split('?')[1] ?? ''));
      if (declared.query) check(declared.query, query, `${what} query`);
      else expect(query, what).toEqual({});
      if (declared.params) check(declared.params, params, `${what} path`);

      expect(request.body !== undefined, `${what}: body`).toBe(declared.body !== undefined);
      if (declared.body) {
        expect(request.headers['content-type'], what).toBe('application/json');
        check(declared.body, request.body, `${what} body`);
      }
    }
  });

  it('shows only answers the contract declares', () => {
    for (const { request, response } of exchanges) {
      const { endpoint } = find(request.method, request.path);
      const what = `${request.line} -> ${response.status}`;
      const code = (response.body as { error?: { code?: string } } | undefined)?.error?.code;
      // Every secured operation refuses a missing or ended session; the contract says so once, not on each one.
      if (response.status === 401 && code === 'UNAUTHENTICATED' && secured(endpoint)) continue;

      const declared = endpoint.responses[response.status as keyof EndpointContract['responses']];
      expect(declared, `${what} is declared`).toBeDefined();
      expect(response.body !== undefined, `${what}: body`).toBe(declared!.schema !== undefined);
      if (declared!.schema) check(declared!.schema, response.body, what);
      if (response.status >= 400) expect(declared!.description, what).toMatch(new RegExp(`\\b${code}\\b`));
    }
  });

  it('shows every operation made for the apps, succeeding', () => {
    const succeeded = new Set(
      exchanges
        .filter((e) => e.response.status < 300)
        .map((e) => find(e.request.method, e.request.path).endpoint.id),
    );
    expect(forApps.filter((e) => !succeeded.has(e.id)).map((e) => e.id)).toEqual([]);
  });

  it('says for every operation of the apps whether it is stable', () => {
    const rows = [
      ...guide.matchAll(/^\| `(GET|POST|PUT|PATCH|DELETE) (\/v1\/[^`]+)` \| (stable|may change) \|$/gm),
    ];
    expect(rows.map((r) => `${r[1]!.toLowerCase()} ${r[2]}`).sort()).toEqual(
      forApps.map((e) => `${e.method} ${e.path}`).sort(),
    );
  });

  it('names only operations that exist', () => {
    for (const [, method, path] of guide.matchAll(/`(GET|POST|PUT|PATCH|DELETE) (\/v1\/[^`]+)`/g)) {
      expect(() => find(method!.toLowerCase(), path!), `${method} ${path}`).not.toThrow();
    }
  });

  it('tells the app what to do about every error code of the operations it shows', () => {
    const table = guide.slice(guide.indexOf('### 3.1'), guide.indexOf('### 3.2'));
    const missing = shown
      .flatMap((e) => errorCodes(e))
      .filter((code) => code !== 'CSRF_FAILED' && !table.includes(`\`${code}\``));
    expect([...new Set(missing)]).toEqual([]);
  });

  it('says what changed whenever a shape or an error code it covers changes', () => {
    const rows = [...guide.matchAll(/^\| `([0-9a-f]{12})` \| \d{4}-\d{2}-\d{2} \| .+ \|$/gm)];
    const fingerprint = fingerprintOf(shown);
    expect(
      rows.at(-1)?.[1],
      `The contract the guide covers changed. Bring docs/api/MOBILE_GUIDE.md up to date, then add a row to 3.3: | \`${fingerprint}\` | <date> | <what changed> |`,
    ).toBe(fingerprint);
  });
});
