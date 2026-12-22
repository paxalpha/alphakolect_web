import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, type APIRequestContext } from '@playwright/test';
import type { SignInAs } from './browser';
import { API } from './synthetic';

// The demonstration scripts as set-up for the tests, and the agent's side, which has no screen in this sprint.

export type Seeded = {
  business: string;
  /** With the second factor the demonstration's set-up enrolled. */
  owner: SignInAs;
  agent: { email: string; password: string };
  packageName: string;
};

export function script(name: string, args: string[] = [], env: Record<string, string> = {}) {
  const path = fileURLToPath(new URL(`../../demo/${name}`, import.meta.url));
  const output = execFileSync(process.execPath, [path, ...args], {
    env: { ...process.env, ...env },
    encoding: 'utf8',
    timeout: 60_000,
  });
  return JSON.parse(output) as unknown;
}

export const seed = () => script('seed.mjs') as Seeded;

/** The agent signed in as the agents' app would be: a token held here only. */
export async function agentSession(request: APIRequestContext, agent: Seeded['agent']) {
  const signedIn = await request.post(`${API}/v1/auth/agent/login`, { data: agent });
  expect(signedIn.status()).toBe(200);
  const { accessToken } = (await signedIn.json()) as { accessToken: string };
  return {
    membership: () =>
      request.get(`${API}/v1/agent/membership`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      }),
    /** One hand-in of cash from a customer, under the key that makes a retry the same hand-in. */
    async collect(customerId: string, amountMinor: string, key: string) {
      const response = await request.post(`${API}/v1/agent/collections`, {
        headers: { Authorization: `Bearer ${accessToken}`, 'Idempotency-Key': key },
        data: { customerId, amountMinor },
      });
      const body = (await response.json()) as { collectionId?: string; error?: { code: string } };
      return { status: response.status(), collectionId: body.collectionId, code: body.error?.code };
    },
  };
}
