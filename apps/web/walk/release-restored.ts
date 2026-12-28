import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { expect, type Page } from '@playwright/test';
import { call, heading, section, signIn } from '../e2e/support/browser';
import { lagosDay } from '../e2e/support/date';
import { all, api } from './api';
import { check, step } from './capture';
import { readyHandIn, type Business, type Customer, type Person } from './release-setup';

const COMPOSE = fileURLToPath(new URL('../../../infrastructure/compose.yaml', import.meta.url));

/** One statement in the CI job's own throwaway database, answered as bare text. */
const database = (statement: string) =>
  execFileSync(
    'docker',
    [
      ...['compose', '-f', COMPOSE, 'exec', '-T', 'postgres'],
      ...['psql', '-U', 'alphakolect', '-d', 'alphakolect', '-At', '-v', 'ON_ERROR_STOP=1', '-c'],
      statement,
    ],
    { encoding: 'utf8' },
  ).trim();

const WIDTHS = { desktop: { width: 1366, height: 768 }, phone: { width: 390, height: 844 } };
type Size = keyof typeof WIDTHS;

/**
 * A restore brings back money for a removed customer: 990 held and 1,000 recorded but not handed in. The owner pays
 * what was already paid, approves the waiting collection on the hand-in screen and pays the rest.
 */
export async function restored(b: Business) {
  // Staff who may record withdrawals, and the branch cashier who approves hand-ins: neither is the owner.
  const roleId = await b.role('Cash desk', [
    'merchant.customers.read',
    'merchant.savings.read',
    'merchant.withdrawals.create',
  ]);
  const desk = await b.join('cash-desk', 'Ngozi Cash Desk', { kind: 'staff', roleId, branchId: b.here });
  // Recording withdrawals needs a second factor, set up at the first sign-in and kept on this object.
  desk.owner = true;
  const clerk = await b.open('cash-desk');
  await signIn(clerk.page, desk, b.name);
  const cashier = await b.open('cashier-restored');
  await signIn(cashier.page, b.cashier, b.name);
  people.clerk = clerk.page;
  people.cashier = cashier.page;
  // An agent of its own, so that the only cash waiting on the hand-in screen is the restored customer's.
  people.agent = await b.join('agent-restored', 'Chidi Restored Agent', { kind: 'agent' });
  for (const size of ['desktop', 'phone'] as const) await journey(b, size);
  await b.o.setViewportSize(WIDTHS.desktop);
  await clerk.context.close();
  await cashier.context.close();
}

const people = {} as { clerk: Page; cashier: Page; agent: Person };

async function journey(b: Business, size: Size) {
  const { o } = b;
  const c = await b.customer(people.agent);
  await api(o, 'POST', '/v1/merchant/remittances', {
    agentMembershipId: people.agent.membershipId,
    collectionIds: [await b.collect(people.agent, c.id, '100000')],
    cashMinor: '100000',
  });
  const waiting = await b.collect(people.agent, c.id, '100000');
  // What recovery runs for a customer the off-server record says was removed, over a database from before it.
  database(`SELECT customers.repeat_anonymisation('${c.id}')`);

  const endpoint = `/v1/merchant/customers/${c.id}`;
  const posts: string[] = [];
  const count = (sent: { method(): string; url(): string }) => {
    if (sent.method() === 'POST' && sent.url().endsWith(`${endpoint}/settlement/payouts`))
      posts.push(sent.url());
  };
  o.on('request', count);
  const movements = () => all(o, `${endpoint}/savings/movements`);
  const owed = section(o, 'Money still owed');
  const amount = owed.getByLabel('Payout amount (NGN)');
  const day = owed.getByLabel('Day it was paid (only if already paid)');
  const review = owed.getByRole('button', { name: 'Review payout' });
  const reviewed = owed.getByRole('group', { name: 'Record this payout' });
  const confirm = reviewed.getByRole('button', { name: 'Record this payout' });
  const picture = async (name: string) => {
    await step(o, `${name}-${size}`, async () => {});
    await o.setViewportSize(WIDTHS[size]);
  };
  const open = async () => {
    await o.goto(`/customers/${c.id}`);
    await expect(heading(o, 'Removed customer')).toBeVisible();
  };

  await o.setViewportSize(WIDTHS[size]);
  await open();
  await expect(owed).toBeVisible();
  await shown(b, c, size, 'owed money');
  const text = await owed.innerText();
  check(
    `${size}: the owner is warned to check before paying or collecting again`,
    text.includes('this money may already have been paid') &&
      text.includes('check whether the agent already handed this cash in'),
    text.replace(/\s+/g, ' ').slice(0, 160),
  );
  await picture('r24-money-owed');
  await staff(b, c, waiting, size);
  await o.setViewportSize(WIDTHS[size]);
  await open();

  const paidOn = lagosDay(-3);
  await amount.fill('990');
  await owed.getByRole('radio', { name: 'Already paid before the restore' }).check();
  await review.click();
  const asked = (await owed.getByRole('alert').allInnerTexts()).join(' / ');
  check(
    `${size}: already paid without its day is not accepted`,
    asked === 'Give the day it was paid.' && (await reviewed.count()) === 0,
    asked || 'no message',
  );
  await day.fill(paidOn);
  await review.click();
  await expect(reviewed).toBeVisible();
  const summary = (await reviewed.innerText()).replace(/\s+/g, ' ');
  check(
    `${size}: already paid is confirmed with its day and no cash to hand over`,
    summary.includes(
      `NGN 990.00 from savings. It was already paid on ${paidOn}: record it, and hand over no cash.`,
    ) &&
      posts.length === 0 &&
      (await movements()).length === 0,
    summary.slice(0, 200),
  );
  await picture('r25-already-paid-review');
  await confirm.dblclick();
  await expect(owed.getByRole('status')).toContainText('Recorded NGN 990.00.');
  await o.waitForTimeout(1500);
  check(
    `${size}: a double press records the payout already made once`,
    posts.length === 1 && (await movements()).length === 1 && (await amount.inputValue()) === '',
    `${posts.length} sent, ${(await movements()).length} movement, form ${(await amount.inputValue()) === '' ? 'empty' : 'still filled'}`,
  );
  await picture('r26-already-paid-recorded');

  await handIn(b, waiting, size);
  await open();
  await expect(owed).toBeVisible();
  await amount.fill('990');
  await owed.getByRole('radio', { name: 'Not paid: pay it now' }).check();
  await review.click();
  await expect(reviewed).toBeVisible();
  const now = (await reviewed.innerText()).replace(/\s+/g, ' ');
  check(
    `${size}: paying now says to hand over the cash`,
    now.includes('NGN 990.00 from savings. It was not paid before: hand over the cash.'),
    now.slice(0, 200),
  );
  await picture('r29-pay-now-review');
  await confirm.dblclick();
  await expect(owed).toHaveCount(0);
  await o.waitForTimeout(1500);
  check(
    `${size}: a double press pays once, and the section then goes`,
    posts.length === 2 && (await movements()).length === 2,
    `${posts.length} sent in all, ${(await movements()).length} movements`,
  );
  const held = await api(o, 'GET', `${endpoint}/savings`);
  check(
    `${size}: nothing is left held for the removed customer`,
    held.savings.amountMinor === '0' && held.targetSavings.amountMinor === '0',
    `savings ${held.savings.amountMinor}, target ${held.targetSavings.amountMinor}`,
  );
  await shown(b, c, size, 'once settled');
  const kept = database(
    `SELECT string_agg(settlement_payment || ' ' || coalesce(settlement_paid_on::text, '-'), ', ' ORDER BY created_at)
       FROM savings.movements WHERE customer_id = '${c.id}'`,
  );
  check(
    `${size}: each movement keeps how it was paid and its day`,
    kept === `already_paid ${paidOn}, paid_now -`,
    kept,
  );
  const again = await call(
    o,
    'POST',
    `${endpoint}/settlement/payouts`,
    { wallet: 'savings', amountMinor: '100', payment: 'paid_now' },
    { idempotencyKey: randomUUID() },
  );
  check(
    `${size}: once settled no further payout is accepted`,
    again.status === 409 && again.body?.error?.code === 'SETTLEMENT_NOT_OPEN',
    `${again.status} ${JSON.stringify(again.body).slice(0, 160)}`,
  );
  await picture('r30-settled');
  o.off('request', count);
}

/** Neither a clerk who may record withdrawals nor the cashier can pay or approve a removed customer's money. */
async function staff(b: Business, c: Customer, waiting: string, size: Size) {
  const { clerk, cashier } = people;
  await clerk.setViewportSize(WIDTHS[size]);
  await clerk.goto(`/customers/${c.id}`);
  const theirs = section(clerk, 'Money still owed');
  await expect(theirs).toBeVisible();
  const said = (await theirs.innerText()).replace(/\s+/g, ' ');
  check(
    `${size}: staff are told only the owner can pay, and have nothing to pay with`,
    said.includes('Only the business owner can pay or approve it.') &&
      (await theirs.getByRole('button').count()) === 0 &&
      (await theirs.getByRole('textbox').count()) === 0 &&
      (await theirs.getByRole('radio').count()) === 0,
    said.slice(0, 160),
  );
  const main = await clerk.getByRole('main').innerText();
  const found = [c.name, c.phone, c.address].filter((word) => main.includes(word));
  const width = await clerk.evaluate(() => document.documentElement.scrollWidth);
  check(
    `${size}: the page staff see holds no removed detail and fits the window`,
    found.length === 0 && width <= WIDTHS[size].width,
    `${found.join('; ') || 'none'}, ${width} px wide`,
  );
  await step(clerk, `r31-staff-money-owed-${size}`, async () => {});
  const direct = await call(
    clerk,
    'POST',
    `/v1/merchant/customers/${c.id}/settlement/payouts`,
    { wallet: 'savings', amountMinor: '100', payment: 'paid_now' },
    { idempotencyKey: randomUUID() },
  );
  check(
    `${size}: a payout sent by staff directly is refused`,
    direct.status === 403 && direct.body?.error?.code === 'OWNER_ONLY',
    `${direct.status} ${direct.body?.error?.code}`,
  );

  const list = () =>
    all(b.o, `/v1/merchant/collections?status=recorded&agentMembershipId=${people.agent.membershipId}`);
  const cash = (await list()).reduce((sum, x) => sum + BigInt(x.amount.amountMinor), 0n);
  await cashier.setViewportSize(WIDTHS[size]);
  await step(cashier, `r32-cashier-restored-hand-in-ready-${size}`, () =>
    readyHandIn(cashier, people.agent.membershipId, cash),
  );
  await cashier.setViewportSize(WIDTHS[size]);
  await cashier.getByRole('button', { name: 'Confirm and approve' }).click();
  await cashier.waitForTimeout(3000);
  const refusal = (await cashier.getByRole('main').getByRole('alert').allInnerTexts()).join(' / ');
  check(
    `${size}: the cashier cannot approve it, and is told why`,
    refusal.includes('Only the business owner can do this') &&
      (await list()).some((x) => x.collectionId === waiting),
    refusal.replace(/\s+/g, ' ') || 'no message',
  );
  await step(cashier, `r33-cashier-restored-hand-in-refused-${size}`, async () => {});
}

/** The waiting collection is approved by the owner through the hand-in screen itself. */
async function handIn(b: Business, waiting: string, size: Size) {
  const { o } = b;
  const list = () =>
    all(o, `/v1/merchant/collections?status=recorded&agentMembershipId=${people.agent.membershipId}`);
  const cash = (await list()).reduce((sum, c) => sum + BigInt(c.amount.amountMinor), 0n);
  await o.setViewportSize(WIDTHS[size]);
  await step(o, `r27-restored-hand-in-ready-${size}`, () => readyHandIn(o, people.agent.membershipId, cash));
  await o.setViewportSize(WIDTHS[size]);
  await o.getByRole('button', { name: 'Confirm and approve' }).dblclick();
  await expect(o.getByRole('status').filter({ hasText: 'Approved:' })).toBeVisible();
  const left = await list();
  check(
    `${size}: the owner approves the waiting collection through the hand-in screen`,
    !left.some((c) => c.collectionId === waiting),
    `${left.length} still waiting, ${cash} kobo handed in`,
  );
  await step(o, `r28-restored-hand-in-approved-${size}`, async () => {});
  await o.setViewportSize(WIDTHS[size]);
}

/** The removed details are not on the page, and the page does not scroll sideways on a phone. */
async function shown(b: Business, c: Customer, size: Size, when: string) {
  const main = await b.o.getByRole('main').innerText();
  const found = [c.name, c.phone, c.address].filter((word) => main.includes(word));
  check(`${size}: no removed detail is on the page, ${when}`, found.length === 0, found.join('; ') || 'none');
  if (size === 'phone') {
    const width = await b.o.evaluate(() => document.documentElement.scrollWidth);
    check(`phone: the page fits 390 wide, ${when}`, width <= 390, `${width} px`);
  }
}
