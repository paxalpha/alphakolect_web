import { createApiClient, type ApiSchemas } from '@alphakolect/contracts/client';
import { createSessionFetch } from './session-fetch';

export type Schemas = ApiSchemas;

let client: ReturnType<typeof createApiClient> | undefined;

/** The browser's API client, generated from the contract. Same origin only. */
export function api(): ReturnType<typeof createApiClient> {
  client ??= createApiClient({
    baseUrl: window.location.origin,
    credentials: 'same-origin',
    fetch: createSessionFetch({
      transport: (request) => fetch(request),
      cookies: () => document.cookie,
    }),
  });
  return client;
}
