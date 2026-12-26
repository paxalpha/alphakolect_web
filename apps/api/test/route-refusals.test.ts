import { AUTH_COOKIES, CSRF_HEADER, endpoints, type EndpointContract } from '@alphakolect/contracts';
import { randomBytes } from 'node:crypto';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, TEST_WEB_ORIGIN } from './support/app.js';
import { customerOf } from './support/customers.js';
import { tenancyFixtures, uniqueEmail } from './support/tenancy.js';

// Who a secured route turns away, for every one of them in the registry. The permission and isolation matrices cover the
// permission, merchant and agent routes; this covers what they leave out — the customer's routes and the routes any
// signed-in user has — and all of them at once, so that a new route is covered without being listed here.

const { app, auth } = await createTestApp();
const fx = tenancyFixtures(app, auth);
const { owner } = fx;

type Audience = 'platform' | 'merchant' | 'agent' | 'customer';
type Transport = 'cookie' | 'bearer';
const AUDIENCES: readonly Audience[] = ['platform', 'merchant', 'agent', 'customer'];
const NATURAL: Record<Audience, Transport> = {
  platform: 'cookie',
  merchant: 'cookie',
  agent: 'bearer',
  customer: 'bearer',
};
const SECURED = (Object.entries(endpoints) as Array<[string, EndpointContract]>).filter(
  ([, e]) => (e.security?.length ?? 0) > 0,
);
const NOTHING = '01900000-0000-7000-8000-00000000beef';
const CSRF = 'csrf-token-for-the-test';

/** A request to the route, with a well-formed id of nothing in each place of its path. */
function open(e: EndpointContract) {
  return request(app)[e.method](e.path.replace(/\{[A-Za-z]+\}/g, NOTHING));
}

function send(e: EndpointContract, token?: string, transport?: Transport) {
  const req = open(e);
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

/** A live session of each audience, from one business (and the platform). */
async function sessions() {
  const b = await fx.business();
  const agent = await fx.member(b, 'agent');
  const customerId = await customerOf(owner, b.merchantId, b.branchId);
  const identityId = (
    await owner.query(`INSERT INTO identity.identities (email) VALUES ($1) RETURNING id`, [uniqueEmail('cu')])
  ).rows[0].id as string;
  await owner.query(`UPDATE customers.customers SET identity_id = $2 WHERE id = $1`, [
    customerId,
    identityId,
  ]);
  return {
    platform: await fx.platformAdmin(),
    merchant: b.owner,
    agent,
    customer: await fx.token(identityId, 'customer', customerId),
  } satisfies Record<Audience, { token: string; sessionId: string }>;
}

describe('who every secured route turns away', () => {
  let live: Awaited<ReturnType<typeof sessions>>;
  beforeAll(async () => {
    live = await sessions();
  });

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

  it.each(AUDIENCES)('a %s session in the other transport: 401 everywhere', async (audience) => {
    const other: Transport = NATURAL[audience] === 'cookie' ? 'bearer' : 'cookie';
    expect(await answers(live[audience].token, other)).toEqual(all(401, 'UNAUTHENTICATED'));
  });

  it.each(AUDIENCES)('a %s session reaches no route of another audience', async (audience) => {
    const transport = NATURAL[audience];
    const scheme = transport === 'cookie' ? 'cookieSession' : 'bearer';
    const others = SECURED.filter(([, e]) => e.audience !== audience && e.audience !== 'authenticated');
    expect(others.length).toBeGreaterThan(0);
    const got: string[] = [];
    for (const [id, e] of others) {
      const res = await send(e, live[audience].token, transport);
      got.push(`${id} ${res.status} ${res.body?.error?.code ?? ''}`);
    }
    // A route that does not take this kind of credential at all does not get as far as the audience.
    expect(got).toEqual(
      others.map(([id, e]) =>
        e.security!.includes(scheme) ? `${id} 403 WRONG_AUDIENCE` : `${id} 401 UNAUTHENTICATED`,
      ),
    );
  });

  // The audience is read from the signed token before the session is looked up, so another audience's route answers
  // WRONG_AUDIENCE, revoked or not (checked above). What revocation decides is the routes the session could reach.
  it.each(AUDIENCES)('a revoked %s session: 401 on every route it could reach, at once', async (audience) => {
    const s = (await sessions())[audience];
    const reachable = SECURED.filter(([, e]) => e.audience === audience || e.audience === 'authenticated');
    expect(reachable.length).toBeGreaterThan(0);
    await auth.identity.revokeSession(s.sessionId, 'logout');
    const got: string[] = [];
    for (const [id, e] of reachable) {
      const res = await send(e, s.token, NATURAL[audience]);
      got.push(`${id} ${res.status} ${res.body?.error?.code ?? ''}`);
    }
    expect(got).toEqual(reachable.map(([id]) => `${id} 401 UNAUTHENTICATED`));
  });

  it.each(['platform', 'merchant'] as const)(
    'a %s session without the CSRF proof changes nothing on any of its routes: 403',
    async (audience) => {
      const changes = SECURED.filter(
        ([, e]) =>
          e.method !== 'get' &&
          e.security!.includes('cookieSession') &&
          (e.audience === audience || e.audience === 'authenticated'),
      );
      expect(changes.length).toBeGreaterThan(0);
      const got: string[] = [];
      for (const [id, e] of changes) {
        const res = await open(e)
          .set('Cookie', `${AUTH_COOKIES.access}=${live[audience].token}; ${AUTH_COOKIES.csrf}=${CSRF}`)
          .set('Origin', TEST_WEB_ORIGIN)
          .send({});
        got.push(`${id} ${res.status} ${res.body?.error?.code ?? ''}`);
      }
      expect(got).toEqual(changes.map(([id]) => `${id} 403 CSRF_FAILED`));
    },
  );
});
