import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import type { Schemas } from '../src/api/client';
import { call as api, mailedToken, synthetic, syntheticPassword } from '../demo/api.mjs';
import { call, section, signIn } from './support/browser';
import { enrolledCustomer, listed, setUp } from './support/business';
import { lagosDay } from './support/date';
import { agentSession, seed, type Seeded } from './support/demo';

// Cash hand-ins against the real API: more than one hand-in's worth for one agent (over two pages of the list), and a
// plain one for another. The seeded package takes a fee of 1% of each collection.

test.use({ actionTimeout: 15_000 });

async function secondAgent(page: Page): Promise<Seeded['agent']> {
  const agent = { email: `agent-${synthetic()}@example.test`, password: syntheticPassword() };
  const invited = await call(page, 'POST', '/v1/merchant/invitations', { email: agent.email, kind: 'agent' });
  expect(invited.status).toBe(201);
  await api('POST', '/v1/auth/password/setup', {
    body: { token: await mailedToken(agent.email, 'set-password'), password: agent.password },
    expect: 204,
  });
  return agent;
}

/** Every collection in a state, over every page. */
async function everyCollection(page: Page, status: string) {
  const items: Schemas['Collection'][] = [];
  let cursor = '';
  do {
    const answer = await call(page, 'GET', `/v1/merchant/collections?status=${status}&limit=100${cursor}`);
    expect(answer.status).toBe(200);
    const body = answer.body as Schemas['CollectionList'];
    items.push(...body.items);
    cursor = body.nextCursor ? `&cursor=${encodeURIComponent(body.nextCursor)}` : '';
  } while (cursor);
  return items;
}

test('more than one hand-in of collections is approved in batches, each collection once', async ({
  page,
  request,
}) => {
  test.setTimeout(300_000);
  const business = seed();
  await signIn(page, business.owner, business.business);
  const ids = await setUp(page, business.agent.email);
  const ada = await enrolledCustomer(page, ids);
  const bem = await enrolledCustomer(page, ids);
  const other = await secondAgent(page);
  const otherIds = await setUp(page, other.email);
  const chi = await enrolledCustomer(page, otherIds);

  const first = await agentSession(request, business.agent);
  for (let n = 0; n < 205; n += 1) {
    const made = await first.collect((n % 2 === 0 ? ada : bem).customerId, '50000', randomUUID());
    expect(made.status).toBe(201);
  }
  const second = await agentSession(request, other);
  for (let n = 0; n < 25; n += 1) {
    const made = await second.collect(chi.customerId, '60000', randomUUID());
    expect(made.status).toBe(201);
  }

  await page.goto('/remittances');
  const approve = section(page, 'Approve a hand-in');
  const agent = approve.getByRole('combobox', { name: 'Agent' });
  const cash = approve.getByLabel('Cash counted (NGN)');
  const review = approve.getByRole('button', { name: 'Review approval' });
  const confirm = approve.getByRole('button', { name: 'Confirm and approve' });

  // Over the limit: the button does not claim to take all of them.
  await agent.selectOption(ids.agentMembershipId);
  await expect(approve).toContainText('0 of 205 ticked');
  await expect(approve).toContainText('5 more stay for the next one');
  await expect(approve.getByRole('button', { name: 'Select all' })).toHaveCount(0);
  await approve.getByRole('button', { name: 'Select first 200' }).click();
  await expect(approve).toContainText('200 of 205 ticked');

  // Counted cash does not outlive the set it was counted for.
  await cash.fill('100,000');
  await approve.getByRole('checkbox').first().uncheck();
  await expect(cash).toHaveValue('');
  await approve.getByRole('checkbox').first().check();
  await expect(cash).toHaveValue('');
  await cash.fill('100,000');
  await agent.selectOption(otherIds.agentMembershipId);
  await expect(cash).toHaveValue('');
  await agent.selectOption(ids.agentMembershipId);
  await expect(approve).toContainText('0 of 205 ticked');

  // The first batch is approved, and the reload after it fails: nothing more can be approved from the old list.
  await approve.getByRole('button', { name: 'Select first 200' }).click();
  await cash.fill('100,000');
  await review.click();
  const listing = /\/v1\/merchant\/collections\?/;
  await page.route(listing, (route) =>
    route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', message: 'synthetic' } } }),
  );
  await confirm.click();
  await expect(page.getByRole('status').filter({ hasText: 'Approved: 200 collection(s)' })).toContainText(
    'cash NGN 100,000.00, fees NGN 1,000.00',
  );
  await expect(approve.getByRole('alert')).toContainText('could not be reloaded', { timeout: 30_000 });
  await expect(review).toBeDisabled();
  await page.unroute(listing);
  await approve.getByRole('button', { name: 'Try again' }).click();
  await expect(approve).toContainText('0 of 5 ticked');
  await expect(review).toBeEnabled();

  await approve.getByRole('button', { name: 'Select all' }).click();
  await cash.fill('2,500');
  await review.click();
  await confirm.click();
  await expect(page.getByRole('status').filter({ hasText: 'Approved: 5 collection(s)' })).toContainText(
    'cash NGN 2,500.00, fees NGN 25.00',
  );

  // The other agent's plain hand-in, untouched until now.
  await expect(approve).toContainText('0 of 25 ticked');
  await approve.getByRole('button', { name: 'Select all' }).click();
  await cash.fill('15,000');
  await review.click();
  await confirm.click();
  await expect(page.getByRole('status').filter({ hasText: 'Approved: 25 collection(s)' })).toContainText(
    'cash NGN 15,000.00, fees NGN 150.00',
  );
  await expect(approve).toContainText('No collections are awaiting approval.');

  // Nothing left out and nothing twice.
  expect(await everyCollection(page, 'recorded')).toEqual([]);
  const approved = await everyCollection(page, 'approved');
  expect(new Set(approved.map((item) => item.collectionId)).size).toBe(230);
  expect(approved).toHaveLength(230);
  const handIns = await listed<Schemas['Remittance']>(page, '/v1/merchant/remittances');
  expect(handIns.map((item) => item.collectionCount).sort((a, b) => a - b)).toEqual([5, 25, 200]);

  for (const [customer, savings] of [
    [ada, '5098500'],
    [bem, '5049000'],
    [chi, '1485000'],
  ] as const) {
    const held = await call(page, 'GET', `/v1/merchant/customers/${customer.customerId}/savings`);
    expect(held.body).toMatchObject({
      savings: { amountMinor: savings },
      awaitingConfirmation: { amountMinor: '0' },
    });
  }
  const accounts = await listed<Schemas['LedgerAccount']>(page, '/v1/merchant/ledger/accounts');
  const closing = async (code: string) => {
    const account = accounts.find((item) => item.code === code && item.subject === null)!;
    const answer = await call(
      page,
      'GET',
      `/v1/merchant/ledger/accounts/${account.accountId}/statement?from=${lagosDay(-1)}&to=${lagosDay(1)}`,
    );
    return (answer.body as Schemas['AccountStatement']).closingBalance.amountMinor;
  };
  // Cash at office, fee income, and nothing still awaiting confirmation.
  expect(await closing('1200')).toBe('11750000');
  expect(await closing('4110')).toBe('117500');
  expect(await closing('2190')).toBe('0');
});
