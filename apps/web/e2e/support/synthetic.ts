import { randomBytes } from 'node:crypto';
import { expect, type APIRequestContext } from '@playwright/test';
import type { SignInAs } from './browser';

// Set-up of synthetic people and businesses through the API's own public operations and the mail catcher. Nothing
// writes to the database, and nothing here is real.

export const API = 'http://127.0.0.1:4000';
const MAIL = 'http://127.0.0.1:8025';

export type Person = SignInAs & { business: string };

export function person(label: string): Person {
  const id = randomBytes(5).toString('hex');
  return {
    email: `${label}-${id}@example.test`,
    password: `synthetic ${randomBytes(12).toString('hex')}`,
    business: `Synthetic ${label} ${id}`,
  };
}

/** The token of the newest message to this address whose link points at the given page. */
export async function mailedToken(request: APIRequestContext, to: string, page: string): Promise<string> {
  const link = new RegExp(`/${page}#token=([A-Za-z0-9._~-]+)`);
  let token: string | undefined;
  await expect
    .poll(
      async () => {
        const found = await request.get(`${MAIL}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`);
        const { messages = [] } = (await found.json()) as { messages?: Array<{ ID: string }> };
        for (const message of messages) {
          const full = await request.get(`${MAIL}/api/v1/message/${message.ID}`);
          token = link.exec(((await full.json()) as { Text: string }).Text)?.[1];
          if (token) return true;
        }
        return false;
      },
      { message: `an email to ${to} linking to /${page}`, timeout: 20_000 },
    )
    .toBe(true);
  return token!;
}

/** A business and its owner, signed up and verified. */
export async function newBusiness(request: APIRequestContext, label: string): Promise<Person> {
  const owner: Person = { ...person(label), owner: true };
  const signup = await request.post(`${API}/v1/auth/signup`, {
    data: { email: owner.email, password: owner.password, businessName: owner.business },
  });
  expect(signup.status()).toBe(202);
  const token = await mailedToken(request, owner.email, 'verify-email');
  const verified = await request.post(`${API}/v1/auth/email/verify`, { data: { token } });
  expect(verified.status()).toBe(204);
  return owner;
}
