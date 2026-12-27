import { randomBytes, randomUUID } from 'node:crypto';
import { expect, type APIRequestContext } from '@playwright/test';
import { call, signIn, type SignInAs } from '../e2e/support/browser';
import { agentSession } from '../e2e/support/demo';
import { API, mailedToken } from '../e2e/support/synthetic';
import { all, api } from './api';
import { check, note, step } from './capture';
import type { Business } from './release-setup';

const refusal = (status: number) => status === 403 || status === 404 || status === 422;

/** One business, one branch and one agent cannot read or change what belongs to another. */
export async function isolation(b: Business, request: APIRequestContext) {
  const mine = await b.customer(b.agentA);
  const away = await b.customer(b.agentB, b.there);
  const waiting = await b.collect(b.agentA, mine.id, '150000');
  const awayWaiting = await b.collect(b.agentB, away.id, '120000');
  await api(b.o, 'POST', '/v1/merchant/remittances', {
    agentMembershipId: b.agentA.membershipId,
    collectionIds: [await b.collect(b.agentA, mine.id, '60000')],
    cashMinor: '60000',
  });
  const [handIn] = await all(b.o, '/v1/merchant/remittances');

  // Another business altogether.
  const id = randomBytes(4).toString('hex');
  const other: SignInAs = {
    email: `intruder-${id}@example.test`,
    password: `synthetic ${randomBytes(12).toString('hex')}`,
    owner: true,
  };
  const name = `Neighbouring ${id} Traders`;
  const signup = await request.post(`${API}/v1/auth/signup`, {
    data: { email: other.email, password: other.password, businessName: name },
  });
  expect(signup.status()).toBe(202);
  const token = await mailedToken(request, other.email, 'verify-email');
  expect((await request.post(`${API}/v1/auth/email/verify`, { data: { token } })).status()).toBe(204);
  const { context, page } = await b.open('neighbour');
  await signIn(page, other, name);

  const tries = [
    ['GET', `/v1/merchant/customers/${mine.id}`],
    ['GET', `/v1/merchant/customers/${mine.id}/savings`],
    ['GET', `/v1/merchant/customers/${mine.id}/savings/movements`],
    ['POST', `/v1/merchant/customers/${mine.id}/deactivate`],
    ['POST', `/v1/merchant/customers/${mine.id}/anonymisation`],
    ['POST', `/v1/merchant/customers/${mine.id}/withdrawals`, { wallet: 'savings', amountMinor: '100' }],
    ['POST', `/v1/merchant/collections/${waiting}/cancellation`, { reason: 'not mine' }],
    ['POST', `/v1/merchant/members/${b.agentA.membershipId}/deactivate`],
    [
      'POST',
      '/v1/merchant/remittances',
      { agentMembershipId: b.agentA.membershipId, collectionIds: [waiting], cashMinor: '150000' },
    ],
  ] as const;
  const answers: string[] = [];
  let kept = true;
  for (const [method, path, body] of tries) {
    const res = await call(page, method, path, body, { idempotencyKey: randomUUID() });
    answers.push(`${res.status}`);
    kept &&= refusal(res.status);
  }
  check('another business is refused every read and change of this one’s records', kept, answers.join(' '));

  // A hand-in naming records of another business must be answered like one naming records that do not exist: a
  // difference would tell the asker that the record is there. The request id is the only part that may differ.
  const nobody = () => `01900000-0000-7000-8000-${randomBytes(6).toString('hex')}`;
  const answered = async (agentMembershipId: string, collectionId: string) => {
    const res = await call(
      page,
      'POST',
      '/v1/merchant/remittances',
      { agentMembershipId, collectionIds: [collectionId], cashMinor: '150000' },
      { idempotencyKey: randomUUID() },
    );
    return `${res.status} ${res.body?.error?.code} ${res.body?.error?.message}`;
  };
  const unknown = await answered(nobody(), nobody());
  const same = [
    await answered(b.agentA.membershipId, waiting),
    await answered(b.agentA.membershipId, nobody()),
    await answered(nobody(), waiting),
  ];
  check(
    'a hand-in naming another business’s records is answered exactly as one naming records that do not exist',
    same.every((a) => a === unknown),
    `theirs: ${same.join(' / ')} — nobody’s: ${unknown}`,
  );
  const theirs = JSON.stringify([
    await all(page, '/v1/merchant/customers'),
    await all(page, '/v1/merchant/collections'),
    await all(page, '/v1/merchant/remittances'),
    await all(page, '/v1/merchant/members'),
  ]);
  const leaked = [mine.id, mine.name, mine.phone, waiting, handIn!.remittanceId, b.agentA.email].filter((x) =>
    theirs.includes(x),
  );
  check('its lists hold nothing of this business', leaked.length === 0, leaked.join(', ') || 'nothing');
  await step(page, 'r24-neighbour-opens-a-customer-address', () => page.goto(`/customers/${mine.id}`));
  const text = await page.locator('body').innerText();
  check('nor does the customer’s address show them on screen', !text.includes(mine.name), page.url());
  const after = (await all(b.o, '/v1/merchant/collections')).find((c) => c.collectionId === waiting)!.status;
  const status = (await api(b.o, 'GET', `/v1/merchant/customers/${mine.id}`)).status;
  check('and nothing was changed', after === 'recorded' && status === 'active', `${after}, ${status}`);
  await context.close();

  // Another branch of the same business.
  const cashier = await b.open('cashier-isolation');
  await signIn(cashier.page, b.cashier, b.name);
  const read = await call(cashier.page, 'GET', `/v1/merchant/customers/${away.id}`);
  const listed = (await all(cashier.page, '/v1/merchant/customers')).some((c) => c.customerId === away.id);
  const seen = (await all(cashier.page, '/v1/merchant/collections')).some(
    (c) => c.collectionId === awayWaiting,
  );
  const taken = await call(cashier.page, 'POST', '/v1/merchant/remittances', {
    agentMembershipId: b.agentB.membershipId,
    collectionIds: [awayWaiting],
    cashMinor: '120000',
  });
  check(
    'a branch cashier cannot read or take in another branch’s cash',
    refusal(read.status) && !listed && !seen && refusal(taken.status),
    `customer ${read.status}, listed ${listed}, collection listed ${seen}, hand-in ${taken.status}`,
  );
  await cashier.context.close();

  // Another agent's customer.
  const playwrightAgent = await agentSession(request, b.agentB);
  const grab = await playwrightAgent.collect(mine.id, '70000', randomUUID());
  check(
    'an agent cannot record cash for another agent’s customer',
    !grab.collectionId,
    `${grab.status} ${grab.code}`,
  );

  // The same entry sent again, one after the other and both at once.
  const count = async () =>
    (await all(b.o, `/v1/merchant/collections?agentMembershipId=${b.agentB.membershipId}`)).length;
  const own = await b.customer(b.agentB);
  const before = await count();
  const key = randomUUID();
  const first = await playwrightAgent.collect(own.id, '80000', key);
  const again = await playwrightAgent.collect(own.id, '80000', key);
  const both = randomUUID();
  const pair = await Promise.all([
    playwrightAgent.collect(own.id, '90000', both),
    playwrightAgent.collect(own.id, '90000', both),
  ]);
  check(
    'an agent’s entry sent twice is one collection',
    (await count()) === before + 2 && first.collectionId === again.collectionId,
    `${(await count()) - before} for two entries sent twice; at once answered ${pair.map((p) => p.status).join(',')}`,
  );
  const app = await call(b.o, 'POST', `/v1/merchant/customers/${own.id}/app-invitation`, undefined, {
    idempotencyKey: randomUUID(),
  });
  note(
    'release.txt',
    `NOTE an invitation to the customer app is answered ${app.status} ${app.body?.error?.code ?? ''}`,
  );

  // Nothing of this part is left waiting for a later one.
  for (const c of await all(b.o, '/v1/merchant/collections?status=recorded'))
    await api(b.o, 'POST', `/v1/merchant/collections/${c.collectionId}/cancellation`, {
      reason: 'end of check',
    });
}
