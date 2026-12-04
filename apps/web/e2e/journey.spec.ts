import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { newBusiness, type Person } from './support/synthetic';

// The sprint's one journey, on the built web app and API with synthetic data: staff create and enrol a customer, an
// agent records a collection (by the demonstration script), staff approve the cash hand-in, and the customer's
// balance and history show it. Another business sees none of it.

type Seeded = {
  business: string;
  owner: { email: string; password: string };
  agent: { email: string; password: string };
  packageName: string;
};

function script(name: string, args: string[] = [], env: Record<string, string> = {}) {
  const path = fileURLToPath(new URL(`../demo/${name}`, import.meta.url));
  const output = execFileSync(process.execPath, [path, ...args], {
    env: { ...process.env, ...env },
    encoding: 'utf8',
    timeout: 60_000,
  });
  return JSON.parse(output) as unknown;
}

async function signIn(page: Page, who: { email: string; password: string }, business: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(who.email);
  await page.getByLabel('Password').fill(who.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { level: 1, name: business })).toBeVisible();
}

const section = (page: Page, name: string) => page.getByRole('region', { name, exact: true });

test('from a new customer to an approved collection on their balance', async ({ page, browser, request }) => {
  test.setTimeout(120_000);
  const seeded = script('seed.mjs') as Seeded;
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
