// Shared by the demonstration scripts. They use only the API's public operations, with synthetic data, against an API
// and a mail catcher on this machine. They are not a way for staff to work (docs/mvp/WEB_SLICE.md §2).
import { randomBytes } from 'node:crypto';
import process from 'node:process';
import { setTimeout as sleep } from 'node:timers/promises';
import { totpCode } from './totp.mjs';

export const API = 'http://127.0.0.1:4000';
const MAIL = 'http://127.0.0.1:8025';
/** Must be one of the API's WEB_ORIGINS; the private preview passes its forwarded address. */
const ORIGIN = process.env.PREVIEW_ORIGIN ?? 'http://localhost:3000';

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

/** The headers a browser holding this answer's cookies would send for a change. */
function browserHeaders(response) {
  const jar = response.headers.getSetCookie().map((cookie) => cookie.split(';')[0]);
  const csrf = jar.find((cookie) => cookie.startsWith('__Secure-ak_csrf='))?.split('=')[1] ?? '';
  return { Origin: ORIGIN, Cookie: jar.join('; '), 'X-CSRF-Token': csrf };
}

/** A signed-in web session: the calls a browser holding these cookies could make. */
function webSession(response, factor) {
  const headers = browserHeaders(response);
  const send = (method, path, body, expect, extra = {}) =>
    call(method, path, { body, headers: { ...headers, ...extra }, expect }).then((r) => r.answer);
  return {
    factor,
    get: (path, expect = 200) => send('GET', path, undefined, expect),
    post: (path, body, expect = 201, extra) => send('POST', path, body, expect, extra),
    put: (path, body, expect = 200) => send('PUT', path, body, expect),
    end: () => call('POST', '/v1/auth/logout', { headers, expect: 204 }),
  };
}

/**
 * Someone signing in to the web app for the first time, as a browser would. Where a second factor is required (business
 * owners, platform staff) it is set up, and the key and the recovery codes are returned so that the next sign-in is
 * possible.
 */
export async function firstSignIn(audience, email, password) {
  const signedIn = await call('POST', '/v1/auth/login', {
    body: { audience, email, password },
    headers: { Origin: ORIGIN },
    expect: 200,
  });
  if (signedIn.answer.status === 'authenticated') return webSession(signedIn.response);
  if (signedIn.answer.status !== 'mfa_enrollment_required')
    throw new Error(`a first sign-in was not expected to answer ${signedIn.answer.status}`);
  const enrolling = browserHeaders(signedIn.response);
  const started = await call('POST', '/v1/auth/mfa/totp/enrollment', { headers: enrolling, expect: 200 });
  const { secret } = started.answer;
  const confirmed = await call('POST', '/v1/auth/mfa/totp/confirm', {
    body: { code: totpCode(secret) },
    headers: enrolling,
    expect: 200,
  });
  return webSession(confirmed.response, { secret, recoveryCodes: confirmed.answer.recoveryCodes });
}

/** A new business owner, who must set up a second factor before the session can do anything. */
export async function newOwnerSession(email, password) {
  const session = await firstSignIn('merchant', email, password);
  if (!session.factor) throw new Error('a new owner was expected to set up a second factor');
  return session;
}
