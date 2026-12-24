import { AUTH_COOKIES, CSRF_HEADER, endpoints, type EndpointContract } from '@alphakolect/contracts';
import { randomBytes } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createTestApp, TEST_WEB_ORIGIN } from './support/app.js';

// Who a secured route turns away, for every one of them in the registry. The permission and isolation matrices cover the
// permission, merchant and agent routes; this covers what they leave out — the customer's routes and the routes any
// signed-in user has — and all of them at once, so that a new route is covered without being listed here.

const { app } = await createTestApp();
type Transport = 'cookie' | 'bearer';
const SECURED = (Object.entries(endpoints) as Array<[string, EndpointContract]>).filter(
  ([, e]) => (e.security?.length ?? 0) > 0,
);
const NOTHING = '01900000-0000-7000-8000-00000000beef';
const CSRF = 'csrf-token-for-the-test';

function send(e: EndpointContract, token?: string, transport?: Transport) {
  const path = e.path.replace(/\{[A-Za-z]+\}/g, NOTHING);
  const req = request(app)[e.method](path);
  if (token && transport === 'bearer') req.set('Authorization', `Bearer ${token}`);
  if (token && transport === 'cookie') {
    req
      .set('Cookie', `${AUTH_COOKIES.access}=${token}; ${AUTH_COOKIES.csrf}=${CSRF}`)
      .set('Origin', TEST_WEB_ORIGIN)
      .set(CSRF_HEADER, CSRF);
  }
  return e.method === 'get' ? req.send() : req.send({});
}

/** Every secured route's answer to one caller, as `id status code`. */
async function answers(token?: string, transport?: Transport) {
  const out: string[] = [];
  for (const [id, e] of SECURED) {
    const res = await send(e, token, transport);
    out.push(`${id} ${res.status} ${res.body?.error?.code ?? ''}`);
  }
  return out;
}
const all = (status: number, code: string) => SECURED.map(([id]) => `${id} ${status} ${code}`);

describe('who every secured route turns away', () => {
  it('there are secured routes to check', () => {
    expect(SECURED.length).toBeGreaterThan(140);
  });

  it('a caller with no credential: 401 everywhere', async () => {
    expect(await answers()).toEqual(all(401, 'UNAUTHENTICATED'));
  });

  it('a forged token, as a cookie or as a bearer: 401 everywhere', async () => {
    const forged = `not.a.token.${randomBytes(8).toString('hex')}`;
    expect(await answers(forged, 'cookie')).toEqual(all(401, 'UNAUTHENTICATED'));
    expect(await answers(forged, 'bearer')).toEqual(all(401, 'UNAUTHENTICATED'));
  });
});
