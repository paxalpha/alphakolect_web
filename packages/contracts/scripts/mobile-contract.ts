import { endpoints, type EndpointContract } from '../src/index.js';
import { buildDocument } from './openapi-document.js';

// The part of the contract the phone apps may call, and the reference page made from it, for docs/api/. Both are
// generated: test/mobile-contract.test.ts fails when a committed file is stale.

export const MOBILE_CONTRACT_URL = new URL('../../../docs/api/mobile.v1.json', import.meta.url);
export const REFERENCE_URL = new URL('../../../docs/api/REFERENCE.md', import.meta.url);

/** Open to anyone, and of use to an app, outside the two apps' own sign-in paths. */
const ALSO_PUBLIC = ['getHealth', 'forgotPassword'];

/**
 * What an app may call: everything that takes a bearer token (the web app signs in with cookies), and the sign-in,
 * refresh and invitation calls that come before there is one.
 */
export const forApps: EndpointContract[] = Object.values<EndpointContract>(endpoints).filter(
  (e) =>
    e.security?.includes('bearer') ||
    /^\/v1\/auth\/(agent|customer)\//.test(e.path) ||
    ALSO_PUBLIC.includes(e.id),
);

/** The endpoint as an app sees it: a bearer token only, and no cookies in the answers. */
function forAnApp(e: EndpointContract): EndpointContract {
  const responses = Object.fromEntries(
    Object.entries(e.responses).map(([status, r]) => [
      status,
      { description: r.description, ...(r.schema ? { schema: r.schema } : {}) },
    ]),
  ) as EndpointContract['responses'];
  return { ...e, responses, ...(e.security ? { security: ['bearer'] as const } : {}) };
}

/** Without the contract's internal notes (x-…) and the clauses that speak of the web app's cookies. */
function withoutTheWeb(value: unknown): unknown {
  if (typeof value === 'string') return value.replace(/ \([^()]*cookie[^()]*\)|;[^;]*cookie[^;]*/gi, '');
  if (Array.isArray(value)) return value.map(withoutTheWeb);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([k]) => !k.startsWith('x-'))
      .map(([k, v]) => [k, withoutTheWeb(v)]),
  );
}

type Schema = {
  $ref?: string;
  type?: string | string[];
  format?: string;
  enum?: unknown[];
  const?: unknown;
  items?: Schema;
  anyOf?: Schema[];
  oneOf?: Schema[];
  properties?: Record<string, Schema>;
  required?: string[];
  description?: string;
};
type Operation = {
  summary: string;
  security?: unknown[];
  parameters?: { name: string; in: string; required?: boolean; schema: Schema }[];
  requestBody?: { content: { 'application/json': { schema: Schema } } };
  responses: Record<string, { description: string; content?: { 'application/json': { schema: Schema } } }>;
};
type Document = {
  openapi: string;
  info: Record<string, string>;
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, Schema>; securitySchemes: Record<string, unknown> };
};

export function mobileDocument(): Document {
  const registry = Object.fromEntries(forApps.map((e) => [e.id, forAnApp(e)]));
  const document = JSON.parse(JSON.stringify(buildDocument(registry))) as Document;
  document.paths = withoutTheWeb(document.paths) as Document['paths'];
  document.components = withoutTheWeb(document.components) as Document['components'];
  document.info = {
    title: 'AlphaKolect API for the phone apps',
    version: 'v1',
    description:
      'What the agent and customer apps may call. Generated from packages/contracts — do not edit by hand.',
  };
  document.components.securitySchemes = { bearer: document.components.securitySchemes.bearer! };
  return document;
}

export function renderMobileContract(): string {
  return `${JSON.stringify(mobileDocument(), null, 2)}\n`;
}

const anchor = (name: string) => name.toLowerCase();

function typeOf(s: Schema): string {
  if (s.$ref) {
    const name = s.$ref.split('/').at(-1)!;
    return `[${name}](#${anchor(name)})`;
  }
  const any = s.anyOf ?? s.oneOf;
  if (any) return any.map(typeOf).join(' or ');
  if (s.const !== undefined) return `\`${JSON.stringify(s.const)}\``;
  if (s.enum) return s.enum.map((v) => `\`${String(v)}\``).join(', ');
  if (s.type === 'array') return `list of ${typeOf(s.items ?? {})}`;
  if (Array.isArray(s.type)) return s.type.map((type) => typeOf({ ...s, type })).join(' or ');
  if (s.type === 'object' && s.properties) {
    return `{ ${Object.entries(s.properties)
      .map(([k, v]) => `${k}: ${typeOf(v)}`)
      .join(', ')} }`;
  }
  if (!s.type) return 'any';
  return s.format ? `${s.type} (${s.format})` : s.type;
}

const cell = (text: string) => text.replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();

function operationLines(path: string, method: string, op: Operation): string[] {
  const lines = [`### \`${method.toUpperCase()} ${path}\``, '', `${op.summary}.`, ''];
  lines.push(op.security ? 'Needs `Authorization: Bearer <accessToken>`.' : 'No sign-in needed.', '');
  if (op.parameters?.length) {
    lines.push('| Parameter | In | Required | Type |', '|---|---|---|---|');
    for (const p of op.parameters) {
      lines.push(`| \`${p.name}\` | ${p.in} | ${p.required ? 'yes' : 'no'} | ${cell(typeOf(p.schema))} |`);
    }
    lines.push('');
  }
  if (op.requestBody) {
    lines.push(`Body: ${typeOf(op.requestBody.content['application/json'].schema)}`, '');
  }
  lines.push('| Status | Meaning | Body |', '|---|---|---|');
  for (const [status, r] of Object.entries(op.responses)) {
    if (status === 'default') continue;
    const body = r.content ? typeOf(r.content['application/json'].schema) : '–';
    lines.push(`| ${status} | ${cell(r.description)} | ${cell(body)} |`);
  }
  lines.push('');
  return lines;
}

function schemaLines(name: string, s: Schema): string[] {
  const lines = [`### ${name}`, ''];
  if (s.description) lines.push(cell(s.description), '');
  if (!s.properties) return [...lines, cell(typeOf(s)), ''];
  lines.push('| Field | Type | Always there | Notes |', '|---|---|---|---|');
  for (const [field, v] of Object.entries(s.properties)) {
    const always = s.required?.includes(field) ? 'yes' : 'no';
    lines.push(`| \`${field}\` | ${cell(typeOf(v))} | ${always} | ${cell(v.description ?? '')} |`);
  }
  lines.push('');
  return lines;
}

export function renderReference(): string {
  const document = mobileDocument();
  const operations = Object.entries(document.paths).flatMap(([path, methods]) =>
    Object.entries(methods).map(([method, op]) => ({ path, method, op })),
  );
  const groups: [string, RegExp][] = [
    ['Agent app', /^\/v1\/(auth\/)?agent\//],
    ['Customer app', /^\/v1\/(auth\/)?customer\//],
    ['Both apps', /./],
  ];
  const lines = [
    '# AlphaKolect API reference for the phone apps',
    '',
    'Generated from [`mobile.v1.json`](mobile.v1.json) — do not edit by hand. Read [the guide](MOBILE_GUIDE.md) first.',
    '',
    'Every operation can also answer with the standard error ([ErrorResponse](#errorresponse)).',
    '',
  ];
  const listed = new Set<string>();
  for (const [title, matches] of groups) {
    lines.push(`## ${title}`, '');
    for (const { path, method, op } of operations) {
      const key = `${method} ${path}`;
      if (listed.has(key) || !matches.test(path)) continue;
      listed.add(key);
      lines.push(...operationLines(path, method, op));
    }
  }
  lines.push('## Shapes', '');
  for (const [name, schema] of Object.entries(document.components.schemas).sort(([a], [b]) =>
    a < b ? -1 : 1,
  )) {
    lines.push(...schemaLines(name, schema));
  }
  return `${lines.join('\n').trimEnd()}\n`;
}
