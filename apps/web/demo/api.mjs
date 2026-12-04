// Shared by the demonstration scripts. They use only the API's public operations, with synthetic data, against an API
// and a mail catcher on this machine. They are not a way for staff to work (docs/mvp/WEB_SLICE.md §2).
import { randomBytes } from 'node:crypto';
import process from 'node:process';
import { setTimeout as sleep } from 'node:timers/promises';

export const API = 'http://127.0.0.1:4000';
const MAIL = 'http://127.0.0.1:8025';
/** Must be one of the API's WEB_ORIGINS. */
const ORIGIN = 'http://localhost:3000';

export const synthetic = () => randomBytes(5).toString('hex');
export const syntheticPassword = () => `synthetic ${randomBytes(12).toString('hex')}`;

export function print(value) {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

/** One call; anything but the expected status stops the script, naming the code but no secret. */
export async function call(method, path, { body, headers = {}, expect }) {
  const response = await fetch(`${API}${path}`, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  const answer = text ? JSON.parse(text) : undefined;
  if (response.status !== expect)
    throw new Error(`${method} ${path} answered ${response.status} ${answer?.error?.code ?? ''}`);
  return { answer, response };
}

/** The token of the newest message to this address whose link points at the given page. */
export async function mailedToken(to, page) {
  const link = new RegExp(`/${page}#token=([A-Za-z0-9._~-]+)`);
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const found = await fetch(`${MAIL}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`);
    const { messages = [] } = await found.json();
    for (const message of messages) {
      const full = await fetch(`${MAIL}/api/v1/message/${message.ID}`);
      const token = link.exec((await full.json()).Text)?.[1];
      if (token) return token;
    }
    await sleep(500);
  }
  throw new Error(`no email arrived linking to /${page}`);
}

/** A business user signed in as a browser would be: the session cookies, with the CSRF header for changes. */
export async function businessSession(email, password) {
  const { response } = await call('POST', '/v1/auth/login', {
    body: { audience: 'merchant', email, password },
    headers: { Origin: ORIGIN },
    expect: 200,
  });
  const jar = response.headers.getSetCookie().map((cookie) => cookie.split(';')[0]);
  const csrf = jar.find((cookie) => cookie.startsWith('__Secure-ak_csrf='))?.split('=')[1] ?? '';
  const headers = { Origin: ORIGIN, Cookie: jar.join('; '), 'X-CSRF-Token': csrf };
  return {
    post: (path, body, expect = 201) => call('POST', path, { body, headers, expect }).then((r) => r.answer),
    end: () => call('POST', '/v1/auth/logout', { headers, expect: 204 }),
  };
}
