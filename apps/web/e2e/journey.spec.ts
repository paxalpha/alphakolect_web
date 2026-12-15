import { expect, test } from '@playwright/test';
import type { Schemas } from '../src/api/client';
import { formatMoney } from '../src/money';
import { section, signIn } from './support/browser';
import { script, seed } from './support/demo';
import { newBusiness, type Person } from './support/synthetic';

// The sprint's one journey, on the built web app and API with synthetic data: staff create and enrol a customer, an
// agent records a collection (by the demonstration script), staff approve the cash hand-in, and the customer's
// balance and history show it. Another business sees none of it.

test('from a new customer to an approved collection on their balance', async ({
  page,
  browser,
  request,
}, testInfo) => {
  test.setTimeout(120_000);
  const seeded = seed();
  const name = `Synthetic Customer ${seeded.business.split(' ').at(-1)}`;

  await signIn(page, seeded.owner, seeded.business);
  await page.getByRole('link', { name: 'Customers' }).click();
  await expect(page.getByText('No customers yet.')).toBeVisible();

  await page.getByRole('link', { name: 'Add a customer' }).click();
  await page.getByLabel('Full name').fill(name);
  await page.getByLabel('Phone').fill(`+23480${String(Date.now()).slice(-8)}`);
  await page.getByLabel('Agent').selectOption({ label: seeded.agent.email });
  await page.getByRole('button', { name: 'Save customer' }).click();
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
  const customerUrl = page.url();

  await page.getByRole('button', { name: 'Enrol' }).click();
  await expect(page.getByText('Saved. The package applies now.')).toBeVisible();
  await expect(section(page, 'Savings')).toContainText(seeded.packageName);

  const recorded = script('record-collection.mjs', [name, '100000'], {
    AGENT_EMAIL: seeded.agent.email,
    AGENT_PASSWORD: seeded.agent.password,
  }) as { status: string };
  expect(recorded.status).toBe('recorded');

  await page.reload();
  const savings = section(page, 'Savings');
  await expect(savings).toContainText('Recorded, awaiting approvalNGN 1,000.00');
  await expect(savings).toContainText('Savings balanceNGN 0.00');

  await page.getByRole('link', { name: 'Collections', exact: true }).click();
  await expect(page.getByRole('row').filter({ hasText: name })).toContainText('Awaiting approval');

  await page.getByRole('link', { name: 'Remittances' }).click();
  await page.getByRole('checkbox').check();
  await page.getByLabel(/Cash counted/).fill('999');
  await page.getByRole('button', { name: 'Review approval' }).click();
  await page.getByRole('button', { name: 'Confirm and approve' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Nothing was approved' })).toBeVisible();

  await page.getByLabel(/Cash counted/).fill('1,000');
  await page.getByRole('button', { name: 'Review approval' }).click();
  await page.getByRole('button', { name: 'Confirm and approve' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Approved: 1 collection' })).toContainText(
    'cash NGN 1,000.00, fees NGN 10.00',
  );
  await expect(page.getByText('No collections are awaiting approval.')).toBeVisible();

  await page.goto(customerUrl);
  await expect(section(page, 'Savings')).toContainText('Savings balanceNGN 990.00');
  await expect(section(page, 'Savings')).toContainText('Recorded, awaiting approvalNGN 0.00');
  await expect(
    section(page, 'Collections').getByRole('row').filter({ hasText: 'NGN 1,000.00' }),
  ).toContainText('Approved');

  await page.setViewportSize({ width: 360, height: 800 });
  const [balanceSheet] = await Promise.all([
    page.waitForResponse(
      (response) => new URL(response.url()).pathname === '/v1/merchant/reports/balance-sheet',
    ),
    page.getByRole('link', { name: 'Dashboard', exact: true }).click(),
  ]);
  expect(balanceSheet.status()).toBe(200);
  const totals = (await balanceSheet.json()) as Schemas['BalanceSheet'];
  expect(totals.assets.total.amountMinor).toBe('100000');
  expect(totals.liabilities.total.amountMinor).toBe('99000');
  expect(totals.currentEarnings.amountMinor).toBe('1000');
  const summary = section(page, 'Business balance sheet');
  await expect(summary.locator('time')).toHaveText(totals.asOf);
  await expect(summary.locator('dd')).toHaveText([
    formatMoney(totals.assets.total),
    formatMoney(totals.liabilities.total),
    formatMoney(totals.equity.total),
    formatMoney(totals.currentEarnings),
  ]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('p13-dashboard-phone.png'), fullPage: true });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.screenshot({ path: testInfo.outputPath('p13-dashboard-desktop.png'), fullPage: true });

  // Another business: the same address shows nothing of this customer.
  const stranger: Person = await newBusiness(request, 'stranger');
  const other = await browser.newContext();
  const theirs = await other.newPage();
  await signIn(theirs, stranger, stranger.business);
  await theirs.goto(customerUrl);
  await expect(theirs.getByRole('alert').filter({ hasText: 'not found' })).toBeVisible();
  await expect(theirs.getByText(name)).toHaveCount(0);
  await other.close();
});
