import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

// Every business route the contract names, with the permission it asks for, so that a route added later is tried too.
// Loans, investments and payments are out of this release's testing.

// The contract document is read as plain JSON.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Schema = Record<string, any>;
const contract = JSON.parse(
  readFileSync(
    fileURLToPath(new URL('../../../../packages/contracts/openapi/v1.json', import.meta.url)),
    'utf8',
  ),
) as Schema;

// The contract's identifiers are time-ordered (version 7): any other is refused before anything is asked.
const unknownId = () => `01900000-0000-7000-8${randomUUID().slice(20, 23)}-${randomUUID().slice(24)}`;

export type Route = {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH';
  path: string;
  permission?: string;
  body?: Schema;
};

export const routes: Route[] = Object.entries(contract.paths as Schema)
  .filter(
    ([path]) =>
      path.startsWith('/v1/merchant/') && !/loan|investment|wallet|webhook|payout-account/.test(path),
  )
  .flatMap(([path, operations]) =>
    Object.entries(operations as Schema).map(([method, operation]) => ({
      method: method.toUpperCase() as Route['method'],
      path,
      permission: (operation as Schema)['x-authorization']?.permission as string | undefined,
      body: (operation as Schema).requestBody?.content?.['application/json']?.schema as Schema | undefined,
    })),
  );

export type Ids = Record<string, string>;

/** The address with these records' ids in it; a random one where there is no such record. */
export const address = (path: string, ids: Ids) =>
  path.replace(/\{(\w+)\}/g, (_, name: string) => ids[name] ?? unknownId()) +
  (path.endsWith('/statement') ? '?from=2020-01-01&to=2099-12-31' : '') +
  (path.endsWith('/audit-events') ? '?from=2026-12-01T00:00:00Z&to=2026-12-02T00:00:00Z' : '') +
  (/trial-balance|balance-sheet$/.test(path) ? '?asOf=2030-01-01' : '') +
  (path.endsWith('profit-and-loss') ? '?from=2020-01-01&to=2030-01-01' : '');

/** A body of the right shape, naming the given records, so that a refusal is about who asks and not about the form. */
export function body(schema: Schema | undefined, ids: Ids, name = ''): unknown {
  if (!schema) return undefined;
  if (schema.$ref) return body(contract.components.schemas[schema.$ref.split('/').pop()], ids, name);
  const choice = schema.anyOf ?? schema.oneOf;
  if (choice)
    return body(
      choice.find((s: Schema) => s.type !== 'null'),
      ids,
      name,
    );
  if (schema.allOf) return Object.assign({}, ...schema.allOf.map((s: Schema) => body(s, ids, name)));
  if (schema.const !== undefined) return schema.const;
  if (schema.enum) return schema.enum[0];
  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
  if (type === 'object' || schema.properties) {
    // A change that requires no one field still asks for at least one.
    const first = ['name', 'fullName', 'narrative'].find((key) => schema.properties?.[key]);
    const keys: string[] = schema.required ?? (first ? [first] : []);
    return Object.fromEntries(keys.map((key) => [key, body(schema.properties[key], ids, key)]));
  }
  if (type === 'array')
    return Array.from({ length: schema.minItems ?? 1 }, () =>
      body(schema.items, ids, name.replace(/s$/, '')),
    );
  if (type === 'boolean') return true;
  if (type === 'integer' || type === 'number') return schema.minimum ?? 1;
  if (ids[name]) return ids[name];
  if (/Id$/.test(name)) return unknownId();
  if (/Minor$/.test(name)) return '100';
  if (name === 'month') return '2026-01';
  if (/(On|Date)$/.test(name) || schema.format === 'date') return '2026-01-01';
  if (/email/i.test(name)) return `planted-${randomUUID().slice(0, 8)}@example.test`;
  if (/phone/i.test(name)) return '+2348100000009';
  if (/code/i.test(name)) return '6999';
  return 'Synthetic refused';
}
