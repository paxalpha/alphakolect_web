import { describe, expect, it } from 'vitest';
import { onRefusedWrite, type Refusal } from '../src/api/refused-writes';
import { createSessionFetch } from '../src/api/session-fetch';

const ORIGIN = 'http://web.test';

function harness(answer: (request: Request, calls: Request[]) => number) {
  const calls: Request[] = [];
  let csrf = 'first';
  const send = createSessionFetch({
    cookies: () => `other=1; __Secure-ak_csrf=${csrf}`,
    lock: (work) => work(),
    transport: async (request) => {
      calls.push(request);
      const status = answer(request, calls);
      if (request.url.endsWith('/v1/auth/refresh') && status === 204) csrf = 'second';
      return new Response(null, { status });
    },
  });
  const paths = () => calls.map((c) => `${c.method} ${new URL(c.url).pathname}`);
  return { send, calls, paths };
}

const expiredOnce = (request: Request, calls: Request[]) => {
  if (request.url.endsWith('/refresh')) return 204;
  return calls.some((c) => c.url.endsWith('/refresh')) ? 200 : 401;
};

describe('session transport', () => {
  it('sends the CSRF header on a change and not on a read, and never an Authorization header', async () => {
    const h = harness(() => 200);
    await h.send(new Request(`${ORIGIN}/v1/auth/logout`, { method: 'POST' }));
    await h.send(new Request(`${ORIGIN}/v1/merchant/membership`));
    expect(h.calls[0]!.headers.get('X-CSRF-Token')).toBe('first');
    expect(h.calls[1]!.headers.get('X-CSRF-Token')).toBeNull();
    expect(h.calls.every((c) => !c.headers.has('Authorization'))).toBe(true);
  });

  it('renews an expired session once for several reads and repeats them', async () => {
    const h = harness(expiredOnce);
    const answers = await Promise.all([
      h.send(new Request(`${ORIGIN}/v1/merchant/membership`)),
      h.send(new Request(`${ORIGIN}/v1/merchant/membership`)),
    ]);
    expect(answers.map((a) => a.status)).toEqual([200, 200]);
    expect(h.paths().filter((p) => p === 'POST /v1/auth/refresh')).toHaveLength(1);
  });

  it('does not repeat a change that has no idempotency key', async () => {
    const h = harness(expiredOnce);
    const answer = await h.send(
      new Request(`${ORIGIN}/v1/merchant/customers`, { method: 'POST', body: '{}' }),
    );
    expect(answer.status).toBe(401);
    expect(h.paths()).toEqual(['POST /v1/merchant/customers', 'POST /v1/auth/refresh']);
  });

  it('repeats a change that carries an idempotency key, with the same body and the new CSRF token', async () => {
    const h = harness(expiredOnce);
    const answer = await h.send(
      new Request(`${ORIGIN}/v1/merchant/remittances`, {
        method: 'POST',
        body: '{"a":1}',
        headers: { 'Idempotency-Key': 'k' },
      }),
    );
    expect(answer.status).toBe(200);
    const repeated = h.calls[2]!;
    expect(repeated.headers.get('Idempotency-Key')).toBe('k');
    expect(repeated.headers.get('X-CSRF-Token')).toBe('second');
    expect(await repeated.text()).toBe('{"a":1}');
  });

  it('gives up when the session cannot be renewed', async () => {
    const h = harness(() => 401);
    const answer = await h.send(new Request(`${ORIGIN}/v1/merchant/membership`));
    expect(answer.status).toBe(401);
    expect(h.paths()).toEqual(['GET /v1/merchant/membership', 'POST /v1/auth/refresh']);
  });

  it('does not report the session as ended when the renewal itself fails', async () => {
    const h = harness((request) => (request.url.endsWith('/refresh') ? 503 : 401));
    const answers = await Promise.all([
      h.send(new Request(`${ORIGIN}/v1/auth/logout`, { method: 'POST' })),
      h.send(new Request(`${ORIGIN}/v1/merchant/membership`)),
    ]);
    expect(answers.map((a) => a.status)).toEqual([503, 503]);
  });

  it('does not try to renew after a wrong code at sign-in', async () => {
    const h = harness(() => 401);
    await h.send(new Request(`${ORIGIN}/v1/auth/mfa/verify`, { method: 'POST', body: '{}' }));
    expect(h.paths()).toEqual(['POST /v1/auth/mfa/verify']);
  });

  it('does not try to renew after a wrong password', async () => {
    const h = harness(() => 401);
    await h.send(new Request(`${ORIGIN}/v1/auth/login`, { method: 'POST', body: '{}' }));
    expect(h.paths()).toEqual(['POST /v1/auth/login']);
  });
});

describe('a change refused as not allowed', () => {
  async function refusals(statuses: (number | 'lost')[], method = 'POST') {
    const heard: Refusal[] = [];
    const stop = onRefusedWrite((refusal) => heard.push(refusal));
    const h = harness((_, calls) => {
      const status = statuses[calls.length - 1]!;
      if (status === 'lost') throw new TypeError('Synthetic: connection lost');
      return status;
    });
    for (let i = 0; i < statuses.length; i++)
      await h.send(new Request(`${ORIGIN}/v1/merchant/remittances`, { method })).catch(() => {});
    stop();
    return heard;
  }

  it('is said, and a refused read is not', async () => {
    expect(await refusals([403])).toEqual([{ unsure: false }]);
    expect(await refusals([403], 'GET')).toEqual([]);
    expect(await refusals([422])).toEqual([]);
  });

  it('claims nothing about an earlier attempt that got no answer', async () => {
    expect(await refusals(['lost', 403])).toEqual([{ unsure: true }]);
    expect(await refusals([503, 403])).toEqual([{ unsure: true }]);
  });
});
