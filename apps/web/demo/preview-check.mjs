// CI's proof that the private preview works, run inside the dev container: every kind of user signs in through the web
// server, the invented data is there, and the relay and the scheduler are doing their work. Prints no secret.
//   node apps/web/demo/preview-check.mjs
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import process from 'node:process';
import { setTimeout as sleep } from 'node:timers/promises';
import { totpCode } from './totp.mjs';

const state = new URL('../../../.devcontainer/.preview/', import.meta.url);
const accounts = JSON.parse(readFileSync(new URL('accounts.json', state), 'utf8'));
const WEB = 'http://127.0.0.1:3000';

// In a codespace the browser's address is the forwarded one, and the API takes changes from that address only.
if (process.env.CODESPACE_NAME) {
  assert.equal(
    accounts.web,
    `https://${process.env.CODESPACE_NAME}-3000.${process.env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN}`,
  );
}

async function call(method, path, { body, headers = {}, expect }) {
  const response = await fetch(`${WEB}${path}`, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  assert.equal(response.status, expect, `${method} ${path}`);
  return { answer: text ? JSON.parse(text) : undefined, response };
}

function browser(jar) {
  const cookie = [...jar].map(([name, value]) => `${name}=${value}`).join('; ');
  return { Origin: accounts.web, Cookie: cookie, 'X-CSRF-Token': jar.get('__Secure-ak_csrf') ?? '' };
}
const keep = (jar, response) => {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const at = pair.indexOf('=');
    jar.set(pair.slice(0, at), pair.slice(at + 1));
  }
  return jar;
};

/** A code is taken once: wait for one that the set-up cannot have used. */
const nextCode = async (secret) => {
  await sleep(30_000 - (Date.now() % 30_000) + 1_000);
  return totpCode(secret);
};

async function signIn(audience, who) {
  const login = await call('POST', '/v1/auth/login', {
    body: { audience, email: who.email, password: who.password },
    headers: { Origin: accounts.web },
    expect: 200,
  });
  const jar = keep(new Map(), login.response);
  if (who.factor) {
    assert.equal(login.answer.status, 'mfa_required', `${audience} is asked for the second factor`);
    const verified = await call('POST', '/v1/auth/mfa/verify', {
      body: { code: await nextCode(who.factor.secret) },
      headers: browser(jar),
      expect: 200,
    });
    keep(jar, verified.response);
  }
  const { answer: session } = await call('GET', '/v1/auth/session', { headers: browser(jar), expect: 200 });
  assert.equal(session.audience, audience);
  return {
    jar,
    get: async (path) => (await call('GET', path, { headers: browser(jar), expect: 200 })).answer,
  };
}

async function appSignIn(audience, who) {
  const { answer } = await call('POST', `/v1/auth/${audience}/login`, {
    body: { email: who.email, password: who.password },
    expect: 200,
  });
  assert.equal(answer.status, 'authenticated');
  const headers = { Authorization: `Bearer ${answer.accessToken}` };
  return async (path) => (await call('GET', path, { headers, expect: 200 })).answer;
}

const said = (line) => process.stdout.write(`ok  ${line}\n`);

await signIn('platform', accounts.platform);
said('the platform administrator signs in, with the second factor');
const owner = await signIn('merchant', accounts.owner);
said('the business owner signs in, with the second factor');
await signIn('merchant', accounts.cashier);
said('the cashier signs in');

const agent = await appSignIn('agent', accounts.agent);
assert.ok((await agent('/v1/agent/customers')).items.length >= 4);
said('a field agent signs in and has customers');
const customer = await appSignIn('customer', accounts.customer);
assert.notEqual((await customer('/v1/customer/savings')).awaitingConfirmation.amountMinor, '0');
said('a customer signs in and sees a collection waiting');

assert.ok((await owner.get('/v1/merchant/branches')).items.length >= 2);
assert.equal((await owner.get('/v1/merchant/customers')).items.length, 8);
assert.ok((await owner.get('/v1/merchant/collections?status=recorded')).items.length >= 8);
const rent = (await owner.get('/v1/merchant/ledger/accounts')).items.find((a) => a.code === '6910');
const day = (days) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
const statement = await owner.get(
  `/v1/merchant/ledger/accounts/${rent.accountId}/statement?from=${day(31)}&to=${day(-1)}`,
);
assert.equal(statement.items.length, 2);
said('branches, customers, waiting collections and ledger history are there');

// The relay turns the platform's reply to the owner's ticket into a notice.
let notices = 0;
for (let second = 0; second < 60 && notices === 0; second += 1) {
  notices = (await owner.get('/v1/notifications')).items.length;
  if (notices === 0) await sleep(1_000);
}
assert.ok(notices > 0, 'the relay delivered a notice');
assert.match(readFileSync(new URL('logs/jobs.log', state), 'utf8'), /Scheduler pass completed/);
said('the relay has delivered a notice and the scheduler has made a pass');

await call('GET', '/v1/merchant/wallet', { headers: browser(owner.jar), expect: 503 });
said('payments are switched off');

// The latest start's four services are running. A port taken by an older API or web app would have ended the new one;
// the scheduler and the relay have no port, so they are counted.
const commands = readdirSync('/proc')
  .filter((entry) => /^\d+$/.test(entry))
  .map((pid) => {
    try {
      return readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0');
    } catch {
      return []; // it ended while we looked
    }
  });
for (const name of ['api', 'web', 'jobs', 'relay']) {
  const [leader] = readFileSync(new URL(`${name}.pid`, state), 'utf8').split(' ');
  assert.doesNotThrow(() => process.kill(-Number(leader), 0), `the ${name} of the latest start is running`);
}
for (const file of ['dist/server.js', 'dist/jobs-worker.js', 'dist/relay-worker.js']) {
  const found = commands.filter((args) => args[0]?.endsWith('node') && args.includes(file));
  assert.equal(found.length, 1, `one ${file} is running`);
}
said('one API, web app, scheduler and relay are running, from the latest start');
await call('POST', '/v1/auth/logout', {
  headers: { ...browser(owner.jar), Origin: 'https://elsewhere.example' },
  expect: 403,
});
said('a change from another web address is refused');

const logs = readdirSync(new URL('logs/', state))
  .map((file) => readFileSync(new URL(`logs/${file}`, state), 'utf8'))
  .join('');
for (const who of Object.values(accounts)) {
  if (!who.password) continue;
  assert.ok(!logs.includes(who.password), 'no password is written to a log');
  if (who.factor) assert.ok(!logs.includes(who.factor.secret), 'no second-factor key is written to a log');
}
assert.equal(statSync(new URL('accounts.json', state)).mode & 0o077, 0);
said('no password is in the logs, and only this user can read the accounts');
