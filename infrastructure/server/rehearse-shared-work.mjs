// CI ONLY (rehearse-shared.sh): a merchant's working day against the installation, through its public name, while the
// machine's memory is watched. Everything is invented. Runs on the CI runner; the mail is read from the queue of the
// neighbour's mail service inside the virtual machine, which holds it because example.test goes nowhere.
//
//   node rehearse-shared-work.mjs https://<name> <seconds> <file that appears once sign-up is closed again>
//
// It exits with a failure on any answer it did not ask for: a 5xx, a refused step, two approvals of one hand-in, or a
// trial balance that does not balance.
import { execFileSync } from 'node:child_process';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import process from 'node:process';
import { setTimeout as sleep } from 'node:timers/promises';
import { totpCode } from '../../apps/web/demo/totp.mjs';

if (process.env.GITHUB_ACTIONS !== 'true') throw new Error('invented data for CI only');
const [origin, seconds, closed] = process.argv.slice(2);
if (!origin?.startsWith('https://') || !Number(seconds) || !closed)
  throw new Error('use: <https://name> <seconds> <file>');

const id = randomBytes(5).toString('hex');
const password = () => `synthetic ${randomBytes(12).toString('hex')}`;
const inVm = (...args) =>
  execFileSync('sudo', ['lxc', 'exec', 'shared', '--', ...args], { encoding: 'utf8', maxBuffer: 1 << 24 });

async function mailedToken(to, page) {
  const link = new RegExp(`/${page}#token=([A-Za-z0-9._~-]+)`);
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const queue = inVm('postqueue', '-j')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    for (const message of queue.reverse()) {
      if (!message.recipients.some((r) => r.address === to)) continue;
      const text = inVm('postcat', '-bhq', message.queue_id)
        .replace(/=\r?\n/g, '')
        .replace(/=3D/g, '=');
      const token = link.exec(text)?.[1];
      if (token) return token;
    }
    await sleep(1000);
  }
  throw new Error(`no mail linking to /${page} reached the mail service`);
}

const counts = new Map();
async function send(method, path, { body, headers = {}, want }) {
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetch(`${origin}${path}`, {
      method,
      headers: { Origin: origin, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(60_000),
    });
    const text = await response.text();
    counts.set(response.status, (counts.get(response.status) ?? 0) + 1);
    // The limit on requests from one address: waited out.
    if ((response.status === 429 || (response.status === 503 && !text.startsWith('{'))) && attempt < 8) {
      await sleep(5000);
      continue;
    }
    let answer;
    try {
      answer = text ? JSON.parse(text) : undefined;
    } catch {
      answer = text;
    }
    if (want && !want.includes(response.status))
      throw new Error(`${method} ${path} answered ${response.status} ${answer?.error?.code ?? ''}`);
    return { status: response.status, answer, response };
  }
}

function browserHeaders(response) {
  const jar = response.headers.getSetCookie().map((cookie) => cookie.split(';')[0]);
  const csrf = jar.find((cookie) => cookie.startsWith('__Secure-ak_csrf='))?.split('=')[1] ?? '';
  return { Cookie: jar.join('; '), 'X-CSRF-Token': csrf };
}

// ── A business of its own ───────────────────────────────────────────────────────────────────────────────────────
const owner = { email: `owner-${id}@example.test`, password: password() };
const agent = { email: `agent-${id}@example.test`, password: password() };
await send('POST', '/v1/auth/signup', {
  body: { ...owner, businessName: `Invented MFI ${id}` },
  want: [202],
});
// Registered while sign-up is open; everything after waits until it is closed again.
process.stdout.write('registered\n');
for (let n = 0; !existsSync(closed); n += 1) {
  if (n > 300) throw new Error('sign-up was not closed again');
  await sleep(1000);
}
await send('POST', '/v1/auth/email/verify', {
  body: { token: await mailedToken(owner.email, 'verify-email') },
  want: [204],
});
const signedIn = await send('POST', '/v1/auth/login', {
  body: { audience: 'merchant', ...owner },
  want: [200],
});
const enrolling = browserHeaders(signedIn.response);
const started = await send('POST', '/v1/auth/mfa/totp/enrollment', { headers: enrolling, want: [200] });
const confirmed = await send('POST', '/v1/auth/mfa/totp/confirm', {
  body: { code: totpCode(started.answer.secret) },
  headers: enrolling,
  want: [200],
});
const cookies = browserHeaders(confirmed.response);
const asOwner = async (method, path, body, want = [200, 201]) =>
  (await send(method, path, { body, want, headers: { ...cookies, 'Idempotency-Key': randomUUID() } })).answer;

const { branchId } = await asOwner('POST', '/v1/merchant/branches', { name: 'Invented branch' });
const { packageId } = await asOwner('POST', '/v1/merchant/packages', {
  name: 'Invented daily savings',
  kind: 'flexible',
  amountMinor: '50000',
  feeRule: 'percentage',
  feeRateBp: 100,
});
await asOwner('POST', '/v1/merchant/invitations', { email: agent.email, kind: 'agent' });
await send('POST', '/v1/auth/password/setup', {
  body: { token: await mailedToken(agent.email, 'set-password'), password: agent.password },
  want: [204],
});
// A forgotten password, with sign-up closed.
await send('POST', '/v1/auth/password/forgot', { body: { email: agent.email }, want: [200, 202] });
agent.password = password();
await send('POST', '/v1/auth/password/reset', {
  body: { token: await mailedToken(agent.email, 'reset-password'), password: agent.password },
  want: [204],
});
const members = await asOwner('GET', '/v1/merchant/members?limit=100');
const agentMembershipId = members.items.find((m) => m.email === agent.email).membershipId;
const customers = [];
for (let n = 1; n <= 40; n += 1) {
  const { customerId } = await asOwner('POST', '/v1/merchant/customers', {
    branchId,
    agentMembershipId,
    fullName: `Invented Customer ${n} ${id}`,
    phone: `+23481${randomInt(10_000_000, 99_999_999)}`,
    address: `Stall ${n}, Invented Row`,
  });
  await asOwner('PUT', `/v1/merchant/customers/${customerId}/enrolment`, { packageId });
  customers.push({ id: customerId, approved: 0 });
  await sleep(150);
}
const login = await send('POST', '/v1/auth/agent/login', { body: agent, want: [200] });
const bearer = { Authorization: `Bearer ${login.answer.accessToken}` };
process.stdout.write('working\n');

// ── The working day ─────────────────────────────────────────────────────────────────────────────────────────────
const until = Date.now() + Number(seconds) * 1000;
const waiting = [];
const done = { collections: 0, handIns: 0, withdrawals: 0, reports: 0 };
const loop = (pause, act) => async () => {
  while (Date.now() < until) {
    await act();
    await sleep(pause);
  }
};
const day = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(new Date());

const collect = loop(350, async () => {
  const customer = customers[randomInt(customers.length)];
  const { answer } = await send('POST', '/v1/agent/collections', {
    body: { customerId: customer.id, amountMinor: '50000' },
    headers: { ...bearer, 'Idempotency-Key': randomUUID() },
    want: [201],
  });
  waiting.push({ id: answer.collectionId, customer });
  done.collections += 1;
});

// One hand-in of cash, approved twice at the same moment: one approval takes it, the other must be refused.
const handIn = loop(4000, async () => {
  const taken = waiting.splice(0, 12);
  if (!taken.length) return;
  const body = {
    agentMembershipId,
    collectionIds: taken.map((c) => c.id),
    cashMinor: String(taken.length * 50000),
  };
  const both = await Promise.all(
    [1, 2].map(() =>
      send('POST', '/v1/merchant/remittances', {
        body,
        headers: { ...cookies, 'Idempotency-Key': randomUUID() },
      }),
    ),
  );
  const statuses = both.map((r) => r.status).sort();
  if (!(statuses[0] === 201 && statuses[1] >= 400 && statuses[1] < 500))
    throw new Error(`two approvals of one hand-in answered ${statuses.join(' and ')}`);
  for (const c of taken) c.customer.approved += 1;
  done.handIns += 1;
});

const withdraw = loop(3000, async () => {
  const customer = customers.find((c) => c.approved >= 2);
  if (!customer) return;
  customer.approved -= 2;
  await asOwner('POST', `/v1/merchant/customers/${customer.id}/withdrawals`, {
    wallet: 'savings',
    amountMinor: '50000',
  });
  done.withdrawals += 1;
});

const read = loop(1000, async () => {
  const some = customers[randomInt(customers.length)];
  for (const path of [
    `/v1/merchant/reports/trial-balance?asOf=${day()}`,
    `/v1/merchant/reports/balance-sheet?asOf=${day()}`,
    '/v1/merchant/customers?limit=100',
    `/v1/merchant/customers/${some.id}/savings`,
  ])
    await asOwner('GET', path);
  for (const page of ['/', '/customers', `/customers/${some.id}`])
    await send('GET', page, { headers: cookies, want: [200, 307] });
  done.reports += 1;
});

await Promise.all([collect(), collect(), handIn(), withdraw(), read()]);

const trial = await asOwner('GET', `/v1/merchant/reports/trial-balance?asOf=${day()}`);
if (trial.totalDebit.amountMinor !== trial.totalCredit.amountMinor)
  throw new Error('the trial balance does not balance');
if (!done.collections || !done.handIns || !done.withdrawals || !done.reports)
  throw new Error(`part of the work never happened: ${JSON.stringify(done)}`);
process.stdout.write(
  `RESULT work: ${JSON.stringify(done)}, trial balance equal, answers ${JSON.stringify(Object.fromEntries(counts))}\n`,
);
