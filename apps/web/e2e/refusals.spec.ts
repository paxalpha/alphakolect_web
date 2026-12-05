import { randomUUID } from 'node:crypto';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { call, section, signIn } from './support/browser';
import { enrolledCustomer, listed, setUp } from './support/business';
import { agentSession, seed, type Seeded } from './support/demo';

// What must not happen, on the built web app and API with synthetic data: a balance on screen that differs from the
// server's, money counted twice, a staff member doing what they may not, one business reaching another's records, and
// anything shown or done after a session has ended. One business is set up once and the tests share it, in order.

test.describe.configure({ mode: 'serial' });

type Savings = {
  savings: { amountMinor: string };
  awaitingConfirmation: { amountMinor: string };
};
type Collection = { collectionId: string; status: string; fee: { amountMinor: string } | null };
type Remittance = {
  cash: { amountMinor: string };
  feeTotal: { amountMinor: string };
  collectionCount: number;
};

let seeded: Seeded;
let context: BrowserContext;
/** The owner, signed in throughout. */
let owner: Page;
let agent: Awaited<ReturnType<typeof agentSession>>;
let ids: Awaited<ReturnType<typeof setUp>>;
let saver: { customerId: string; name: string };

test.beforeAll(async ({ browser, playwright }) => {
  test.setTimeout(120_000);
  seeded = seed();
  context = await browser.newContext();
  owner = await context.newPage();
  await signIn(owner, seeded.owner, seeded.business);
  ids = await setUp(owner, seeded.agent.email);
  saver = await enrolledCustomer(owner, ids);
  agent = await agentSession(await playwright.request.newContext(), seeded.agent);
});

test.afterAll(async () => {
  await context?.close();
});

async function record(customerId: string, amountMinor: string) {
  const recorded = await agent.collect(customerId, amountMinor, randomUUID());
  expect(recorded.status).toBe(201);
  return recorded.collectionId!;
}

async function savingsOf(customerId: string) {
  const answer = await call(owner, 'GET', `/v1/merchant/customers/${customerId}/savings`);
  expect(answer.status).toBe(200);
  const { savings, awaitingConfirmation } = answer.body as Savings;
  return { savings: savings.amountMinor, awaiting: awaitingConfirmation.amountMinor };
}

const collectionsOf = (customerId: string) =>
  listed<Collection>(owner, `/v1/merchant/collections?customerId=${customerId}`);
const remittances = () => listed<Remittance>(owner, '/v1/merchant/remittances');
const statusOf = async (collectionId: string) =>
  (await collectionsOf(saver.customerId)).find((item) => item.collectionId === collectionId)?.status;

/** The remittance screen with every waiting collection chosen and the cash typed, one press from approval. */
async function review(page: Page, cash: string) {
  await page.goto('/remittances');
  await expect(page.getByRole('checkbox').first()).toBeVisible();
  for (const box of await page.getByRole('checkbox').all()) await box.check();
  await page.getByLabel(/Cash counted/).fill(cash);
  await page.getByRole('button', { name: 'Review approval' }).click();
  await expect(page.getByRole('button', { name: 'Confirm and approve' })).toBeEnabled();
}

const confirm = (page: Page) => page.getByRole('button', { name: 'Confirm and approve' });
const approved = (page: Page) => page.getByRole('status').filter({ hasText: 'Approved:' });

test('after approval the balances, fees and totals on screen are the server’s', async () => {
  const first = await record(saver.customerId, '100000');
  const second = await record(saver.customerId, '60000');
  const mistake = await record(saver.customerId, '55000');
  expect(await savingsOf(saver.customerId)).toEqual({ savings: '0', awaiting: '215000' });

  await owner.goto(`/customers/${saver.customerId}`);
  const entry = section(owner, 'Collections').getByRole('row').filter({ hasText: 'NGN 550.00' });
  await entry.getByRole('button', { name: 'Cancel entry' }).click();
  await entry.getByLabel('Reason').fill('Synthetic: entered twice');
  await entry.getByRole('button', { name: 'Confirm cancellation' }).click();
  await expect(entry).toContainText('Cancelled: Synthetic: entered twice');
  await expect(section(owner, 'Savings')).toContainText('Recorded, awaiting approvalNGN 1,600.00');
  expect(await savingsOf(saver.customerId)).toEqual({ savings: '0', awaiting: '160000' });
  expect(await statusOf(mistake)).toBe('cancelled');

  await review(owner, '1,600');
  await confirm(owner).click();
  await expect(approved(owner)).toContainText('2 collection(s), cash NGN 1,600.00, fees NGN 16.00');

  // The server: 1% of each collection taken as its fee, the rest credited, nothing left waiting.
  expect(await savingsOf(saver.customerId)).toEqual({ savings: '158400', awaiting: '0' });
  const held = await collectionsOf(saver.customerId);
  const feeOf = (collectionId: string) =>
    held.find((item) => item.collectionId === collectionId)?.fee?.amountMinor;
  expect([feeOf(first), feeOf(second)]).toEqual(['1000', '600']);
  const [handIn] = await remittances();
  expect([handIn!.cash.amountMinor, handIn!.feeTotal.amountMinor, handIn!.collectionCount]).toEqual([
    '160000',
    '1600',
    2,
  ]);

  // The screens say the same.
  const past = section(owner, 'Past remittances').getByRole('row').filter({ hasText: 'NGN 1,600.00' });
  await expect(past).toContainText('NGN 16.00');
  await owner.goto(`/customers/${saver.customerId}`);
  await expect(section(owner, 'Savings')).toContainText('Savings balanceNGN 1,584.00');
  await expect(section(owner, 'Savings')).toContainText('Recorded, awaiting approvalNGN 0.00');
  const rows = section(owner, 'Collections').getByRole('row');
  await expect(rows.filter({ hasText: 'NGN 1,000.00' })).toContainText('NGN 10.00');
  await expect(rows.filter({ hasText: 'NGN 600.00' })).toContainText('NGN 6.00');
});

test('a collection handed in twice is recorded once', async () => {
  const before = (await collectionsOf(saver.customerId)).length;
  const key = randomUUID();

  // Both at once: one records it; the other is given the same answer or told to wait.
  const together = await Promise.all([
    agent.collect(saver.customerId, '70000', key),
    agent.collect(saver.customerId, '70000', key),
  ]);
  const accepted = together.filter((answer) => answer.status === 201);
  expect(accepted.length).toBeGreaterThan(0);
  for (const answer of together)
    if (answer.status !== 201) expect(answer.code).toBe('IDEMPOTENCY_IN_PROGRESS');

  const retried = await agent.collect(saver.customerId, '70000', key);
  expect(retried.status).toBe(201);
  expect(new Set([...accepted, retried].map((answer) => answer.collectionId)).size).toBe(1);

  const changed = await agent.collect(saver.customerId, '80000', key);
  expect([changed.status, changed.code]).toEqual([409, 'IDEMPOTENCY_KEY_REUSED']);

  expect(await collectionsOf(saver.customerId)).toHaveLength(before + 1);
  expect(await savingsOf(saver.customerId)).toEqual({ savings: '158400', awaiting: '70000' });
});

test('an approval pressed twice, from two tabs or sent twice at once happens once', async () => {
  const count = (await remittances()).length;

  // The same button twice: one request leaves the browser.
  let sent = 0;
  const counting = (request: { method(): string; url(): string }) => {
    if (request.method() === 'POST' && request.url().endsWith('/v1/merchant/remittances')) sent += 1;
  };
  owner.on('request', counting);
  await review(owner, '700');
  await confirm(owner).dblclick();
  await expect(approved(owner)).toContainText('1 collection(s), cash NGN 700.00');
  await expect(owner.getByText('No collections are awaiting approval.')).toBeVisible();
  owner.off('request', counting);
  expect(sent).toBe(1);

  // A second tab still showing the confirmation, after the first has approved.
  await record(saver.customerId, '80000');
  const other = await context.newPage();
  await review(owner, '800');
  await review(other, '800');
  await confirm(owner).click();
  await expect(approved(owner)).toContainText('1 collection(s), cash NGN 800.00');
  await confirm(other).click();
  await expect(other.getByRole('alert').filter({ hasText: 'changed in the meantime' })).toBeVisible();
  await expect(approved(other)).toHaveCount(0);
  await other.close();

  // The same approval twice at once, as no screen would send it.
  const raced = await record(saver.customerId, '90000');
  const body = { agentMembershipId: ids.agentMembershipId, collectionIds: [raced], cashMinor: '90000' };
  const answers = await Promise.all([
    call(owner, 'POST', '/v1/merchant/remittances', body),
    call(owner, 'POST', '/v1/merchant/remittances', body),
  ]);
  expect(answers.map((answer) => answer.status).sort()).toEqual([201, 409]);

  expect(await remittances()).toHaveLength(count + 3);
  // 1584.00 and then 693.00, 792.00 and 891.00 after the 1% fee.
  expect(await savingsOf(saver.customerId)).toEqual({ savings: '396000', awaiting: '0' });
});
