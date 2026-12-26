import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { endpoints, type EndpointContract } from '../src/index.js';
import { buildDocument } from './openapi-document.js';

// Reading docs/api/MOBILE_GUIDE.md against the contract, for its test (test/mobile-guide.test.ts).

export const guide = readFileSync(
  new URL('../../../docs/api/MOBILE_GUIDE.md', import.meta.url),
  'utf8',
).replace(/\r\n/g, '\n');
const all: EndpointContract[] = Object.values(endpoints);

export type Request = {
  kind: 'request';
  line: string;
  method: string;
  path: string;
  headers: Record<string, string>;
  body: unknown;
};
export type Response = { kind: 'response'; line: string; status: number; body: unknown };

function parse(block: string): Request | Response {
  const gap = block.indexOf('\n\n');
  const head = (gap < 0 ? block : block.slice(0, gap)).trimEnd().split('\n');
  const text = gap < 0 ? '' : block.slice(gap).trim();
  const body: unknown = text ? JSON.parse(text) : undefined;
  const line = head[0]!;
  const status = /^HTTP\/1\.1 (\d{3})$/.exec(line);
  if (status) return { kind: 'response', line, status: Number(status[1]), body };
  const request = /^(GET|POST|PUT|PATCH|DELETE) (\/\S+)$/.exec(line);
  if (!request) throw new Error(`Not a request or an answer: ${line}`);
  const headers = Object.fromEntries(
    head.slice(1).map((h) => {
      const colon = h.indexOf(':');
      return [h.slice(0, colon).toLowerCase(), h.slice(colon + 1).trim()];
    }),
  );
  return { kind: 'request', line, method: request[1]!.toLowerCase(), path: request[2]!, headers, body };
}

export function find(
  method: string,
  path: string,
): { endpoint: EndpointContract; params: Record<string, string> } {
  const bare = path.split('?')[0]!;
  for (const endpoint of all) {
    if (endpoint.method !== method) continue;
    const names = [...endpoint.path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!);
    const match = new RegExp(`^${endpoint.path.replace(/\{\w+\}/g, '([^/]+)')}$`).exec(bare);
    if (match) return { endpoint, params: Object.fromEntries(names.map((n, i) => [n, match[i + 1]!])) };
  }
  throw new Error(`No such operation: ${method.toUpperCase()} ${bare}`);
}

export const fences = [...guide.matchAll(/^```([^\n]*)\n([\s\S]*?)\n```$/gm)];
// The `bash` blocks are the getting-started commands; CI's web workflow runs the same steps.
export const messages = fences.filter((m) => m[1] === 'http').map((m) => parse(m[2]!));
export const exchanges: { request: Request; response: Response }[] = [];
let last: Request | undefined;
for (const message of messages) {
  if (message.kind === 'request') last = message;
  else if (last) exchanges.push({ request: last, response: message });
}
export const shown = [...new Set(exchanges.map((e) => find(e.request.method, e.request.path).endpoint))];

export function errorCodes(endpoint: EndpointContract): string[] {
  return Object.entries(endpoint.responses)
    .filter(([status]) => Number(status) >= 400)
    .flatMap(([, r]) => r.description.match(/\b[A-Z]{3,}(?:_[A-Z]+)+\b|\bUNAUTHENTICATED\b/g) ?? []);
}

/** A digest of the covered operations without their prose: shapes, statuses and error codes. */
export function fingerprintOf(covered: EndpointContract[]): string {
  const document = JSON.parse(JSON.stringify(buildDocument())) as {
    paths: Record<string, Record<string, unknown>>;
    components: { schemas: Record<string, unknown> };
  };
  const PROSE = new Set(['description', 'summary', 'title', 'example', 'examples', 'tags']);
  // Under these keys the names are the contract's own (a field may well be called "description").
  const NAMED = new Set(['properties', 'responses', 'content', 'headers']);
  const shape = (value: unknown, named: boolean, seen: string[]): unknown => {
    if (Array.isArray(value)) return value.map((v) => shape(v, false, seen));
    if (value === null || typeof value !== 'object') return value;
    const ref = (value as { $ref?: string }).$ref;
    if (ref) {
      const name = ref.split('/').at(-1)!;
      if (seen.includes(name)) return name;
      return shape(document.components.schemas[name], false, [...seen, name]);
    }
    return Object.fromEntries(
      Object.entries(value)
        .filter(([k]) => named || !PROSE.has(k))
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([k, v]) => [k, shape(v, !named && NAMED.has(k), seen)]),
    );
  };
  const parts = [...covered]
    .sort((a, b) => (a.id < b.id ? -1 : 1))
    .map((e) => ({
      id: e.id,
      method: e.method,
      path: e.path,
      operation: shape(document.paths[e.path]![e.method], false, []),
      codes: errorCodes(e).sort(),
    }));
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 12);
}
