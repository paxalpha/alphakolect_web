import { createApiClient } from '@alphakolect/contracts/client';

/**
 * The client of the agent screens, the one place that sends a bearer token. The token is held by the caller in the
 * page's memory and given here per call: nothing is stored, no cookie is sent or kept, and the cookie client of the
 * rest of the app is never used for an agent (test/operations.test.ts checks all three).
 */
export function agentApi(token: string | undefined): ReturnType<typeof createApiClient> {
  return createApiClient({
    baseUrl: window.location.origin,
    credentials: 'omit',
    fetch: (request) => {
      if (token) request.headers.set('Authorization', `Bearer ${token}`);
      return fetch(request);
    },
  });
}
