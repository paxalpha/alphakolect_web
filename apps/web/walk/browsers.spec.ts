import { expect, test } from '@playwright/test';
import { signIn } from '../e2e/support/browser';
import { check, step } from './capture';
import { business, readyHandIn } from './release-setup';

// The main path once through the screens, run in Firefox and WebKit: the owner signs in and adds a customer, the
// agent records cash, the cashier takes the hand-in, the owner reads the balance.

test('main path', async ({ browser, request, playwright, browserName }) => {
  const b = await business(browser, request, playwright);
  const name = `Ngozi ${browserName} Customer`;
  await step(b.o, `b1-${browserName}-customer-added`, async () => {
    await b.o.goto('/customers/new');
    await b.o.getByLabel('Full name').fill(name);
    await b.o.getByLabel(/^Phone/).fill('+2348035599999');
    await b.o.getByLabel('Branch').selectOption(b.here);
    await b.o.getByLabel(/^Agent/).selectOption(b.agentA.membershipId);
    await b.o.getByRole('button', { name: 'Save customer' }).click();
    await expect(b.o.getByRole('heading', { name })).toBeVisible();
  });
  const customerId = b.o.url().split('/').pop()!;
  const enrolled = b.o.waitForResponse(
    (r) => r.request().method() === 'PUT' && r.url().endsWith('/enrolment'),
  );
  await b.o.getByLabel('Savings package').selectOption(b.packageId);
  await b.o.getByRole('button', { name: 'Enrol' }).click();
  expect((await enrolled).status()).toBeLessThan(300);

  const agent = await b.open(`agent-${browserName}`);
  await step(agent.page, `b2-${browserName}-collected`, async () => {
    const p = agent.page;
    await p.goto('/agent');
    await p.waitForLoadState('networkidle');
    await p.getByLabel('Email').fill(b.agentA.email);
    await p.getByLabel('Password').fill(b.agentA.password);
    await p.getByRole('button', { name: 'Sign in' }).click();
    await p.getByLabel('Find a customer').fill(name);
    await p.getByRole('button', { name: 'Find' }).click();
    await p.getByRole('radio', { name: new RegExp(name) }).check();
    await p.getByLabel('Cash collected (NGN)').fill('1,500.50');
    await p.getByRole('button', { name: 'Review' }).click();
    await p.getByRole('button', { name: 'Confirm and record' }).click();
    await expect(p.getByRole('status').filter({ hasText: 'Recorded' })).toBeVisible();
  });

  const cashier = await b.open(`cashier-${browserName}`);
  await signIn(cashier.page, b.cashier, b.name);
  await step(cashier.page, `b3-${browserName}-handed-in`, async () => {
    await readyHandIn(cashier.page, b.agentA.membershipId, 150050n);
    await cashier.page.getByRole('button', { name: 'Confirm and approve' }).click();
    await expect(cashier.page.getByRole('status').filter({ hasText: 'Approved:' })).toBeVisible();
  });
  await step(b.o, `b4-${browserName}-statement`, async () => {
    await b.o.goto(`/customers/${customerId}`);
    // 1% fee of 1,500.50 is 15.00 or 15.01; the balance is what is left.
    await expect(b.o.getByRole('main')).toContainText(/1,485\.(49|50)/);
  });
  check(`the main path works in ${browserName}`, true, 'customer, collection, hand-in, balance');
});
