import { randomBytes } from 'node:crypto';
import { request as send, type IncomingHttpHeaders, type OutgoingHttpHeaders } from 'node:http';
import { expect, test } from '@playwright/test';
import { totpCode } from '../demo/totp.mjs';
import { newBusiness } from './support/synthetic';

// The API's rate limits and audit must be told the address of the browser's connection to the web server: not the web
// server's own, which would put every user in one bucket, and never one the caller claims in a header. The caller here
// connects from 127.0.0.2, so that its address differs from the web server's 127.0.0.1.

type Answer = { status: number; headers: IncomingHttpHeaders; body: string };

const CALLER = '127.0.0.2';
const CLAIMED = '203.0.113.7';

function call(method: string, path: string, headers: OutgoingHttpHeaders, body?: string) {
  return new Promise<Answer>((resolve, reject) => {
    const outgoing = send(
      { host: '127.0.0.1', port: 3000, localAddress: CALLER, method, path, headers },
      (response) => {
        let text = '';
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => (text += chunk));
        response.on('end', () =>
          resolve({ status: response.statusCode ?? 0, headers: response.headers, body: text }),
        );
      },
    );
    outgoing.on('error', reject);
    outgoing.end(body);
  });
}

test('the API records the caller’s own address, and no address the caller claims', async ({ request }) => {
  const owner = await newBusiness(request, 'address');
  const agent = `address-probe-${randomBytes(6).toString('hex')}`;
  const claims = {
    'User-Agent': agent,
    'X-Forwarded-For': CLAIMED,
    'X-Real-IP': CLAIMED,
    Forwarded: `for=${CLAIMED}`,
  };

  const signedIn = await call(
    'POST',
    '/v1/auth/login',
    { ...claims, Origin: 'http://localhost:3000', 'Content-Type': 'application/json' },
    JSON.stringify({ audience: 'merchant', email: owner.email, password: owner.password }),
  );
  expect(signedIn.status).toBe(200);

  // An owner's session can do nothing until a second factor is set up; the same headers go along with that too.
  const cookiesOf = (answer: Answer) =>
    (answer.headers['set-cookie'] ?? []).map((cookie) => cookie.split(';')[0]).join('; ');
  const changing = {
    ...claims,
    Origin: 'http://localhost:3000',
    Cookie: cookiesOf(signedIn),
    'X-CSRF-Token': /__Secure-ak_csrf=([^;]+)/.exec(cookiesOf(signedIn))?.[1] ?? '',
  };
  const started = await call('POST', '/v1/auth/mfa/totp/enrollment', changing);
  expect(started.status).toBe(200);
  const code = totpCode((JSON.parse(started.body) as { secret: string }).secret);
  const confirmed = await call(
    'POST',
    '/v1/auth/mfa/totp/confirm',
    { ...changing, 'Content-Type': 'application/json' },
    JSON.stringify({ code }),
  );
  expect(confirmed.status).toBe(200);
  const cookies = cookiesOf(confirmed);

  const day = 24 * 60 * 60 * 1000;
  const window = new URLSearchParams({
    from: new Date(Date.now() - day).toISOString(),
    to: new Date(Date.now() + day).toISOString(),
    limit: '100',
  });
  const read = await call('GET', `/v1/merchant/audit-events?${window}`, { ...claims, Cookie: cookies });
  expect(read.status).toBe(200);

  const { items } = JSON.parse(read.body) as {
    items: Array<{ ip: string | null; userAgent: string | null }>;
  };
  const ours = items.filter((item) => item.userAgent === agent);
  expect(ours.length).toBeGreaterThan(0);
  expect([...new Set(ours.map((item) => item.ip))]).toEqual([CALLER]);
});
