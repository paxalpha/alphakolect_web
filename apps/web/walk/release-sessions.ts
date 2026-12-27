import { expect, type Page } from '@playwright/test';
import { signIn } from '../e2e/support/browser';
import { check, step } from './capture';
import type { Business } from './release-setup';

/** Refresh, sign-out, a session ended elsewhere and the back button: nothing of the business is left to read. */
export async function sessions(b: Business) {
  const customer = await b.customer(b.agentB);
  const secrets = [customer.name, customer.phone, customer.address, b.name];
  const { context, page } = await b.open('cashier-sessions');
  const shown = async (p: Page) => {
    await p.waitForTimeout(2000);
    const text = await p.locator('body').innerText();
    return secrets.filter((s) => text.includes(s));
  };
  const visitRecords = async () => {
    await page.goto('/customers');
    await expect(page.getByText(customer.name)).toBeVisible();
    await page.goto(`/customers/${customer.id}`);
    await expect(page.getByRole('heading', { name: customer.name })).toBeVisible();
  };
  await signIn(page, b.cashier, b.name);
  await visitRecords();
  await page.reload();
  await expect(page.getByRole('heading', { name: customer.name })).toBeVisible();
  check('a refresh keeps the signed-in person on their page', true, 'customer shown again');

  await step(page, 'r5-signed-out', async () => {
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/login$/);
  });
  for (const back of [1, 2]) {
    await step(page, `r6-back-${back}-after-sign-out`, () => page.goBack());
    const found = await shown(page);
    check(
      `going back ${back} after sign-out shows no business data`,
      found.length === 0,
      found.join(', ') || page.url(),
    );
  }
  await page.goto(`/customers/${customer.id}`);
  let found = await shown(page);
  check(
    'the address of a customer shows nothing after sign-out',
    found.length === 0,
    found.join(', ') || page.url(),
  );

  await signIn(page, b.cashier, b.name);
  await visitRecords();
  const other = await context.newPage();
  await other.goto('/dashboard');
  await other.getByRole('button', { name: 'Sign out' }).click();
  await expect(other).toHaveURL(/\/login$/);
  await step(page, 'r7-ended-elsewhere-reload', () => page.reload());
  found = await shown(page);
  check(
    'a session ended in another tab shows nothing on reload',
    found.length === 0,
    found.join(', ') || page.url(),
  );
  await step(page, 'r8-ended-elsewhere-back', () => page.goBack());
  found = await shown(page);
  check('nor on going back', found.length === 0, found.join(', ') || page.url());
  await context.close();
}
