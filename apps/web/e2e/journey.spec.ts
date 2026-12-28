import { expect, test } from '@playwright/test';
import type { Schemas } from '../src/api/client';
import { formatMoney } from '../src/money';
import { heading, inSight, section, signIn, fitsPhone } from './support/browser';
import { script, seed } from './support/demo';
import { newBusiness, type Person } from './support/synthetic';
import { lagosDay } from './support/date';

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

  await page.getByRole('button', { name: 'Review approved hand-in' }).click();
  const reconciliation = section(page, 'Hand-in reconciliation');
  await expect(
    reconciliation
      .getByRole('status')
      .filter({ hasText: 'The linked collections match the approved count.' }),
  ).toBeVisible();
  await expect(reconciliation).toContainText('Cash matched at approvalNGN 1,000.00');
  await expect(reconciliation).toContainText('Fees recorded at approvalNGN 10.00');
  const linkedCollections = reconciliation.getByRole('table', { name: 'Linked collections' });
  await expect(linkedCollections.getByRole('row')).toHaveCount(2);
  const collectionReference = await linkedCollections.getByRole('rowheader').innerText();
  await reconciliation.getByRole('link', { name: 'Review Cash at office statement' }).click();
  const cashStatement = section(page, 'Statement results');
  await expect(cashStatement).toContainText('1200 Cash at office');
  await cashStatement.getByRole('link', { name: 'Cash collection confirmed' }).click();
  const cashJournal = section(page, 'Journal entry details');
  await expect(cashJournal).toContainText(collectionReference);
  await expect(cashJournal.getByRole('row').filter({ hasText: 'Cash at office' })).toContainText(
    'NGN 1,000.00',
  );

  await page.goto(customerUrl);
  await expect(section(page, 'Savings')).toContainText('Savings balanceNGN 990.00');
  await expect(section(page, 'Savings')).toContainText('Recorded, awaiting approvalNGN 0.00');
  await expect(
    section(page, 'Collections').getByRole('row').filter({ hasText: 'NGN 1,000.00' }),
  ).toContainText('Approved');

  await page.getByRole('link', { name: 'Ledger', exact: true }).click();
  const chart = page.getByRole('table', { name: 'Chart of accounts' });
  const customerSavingsAccount = chart
    .getByRole('row')
    .filter({ has: page.getByRole('link', { name: 'Customer savings', exact: true }) });
  await expect(customerSavingsAccount).toContainText('NGN 990.00');
  await customerSavingsAccount.getByRole('link').click();

  // The read APIs support future reporting dates. Use a period that includes this test's posting date in every timezone.
  const from = '2020-01-01';
  const to = '2099-12-31';
  await page.getByLabel('From', { exact: true }).fill(from);
  await page.getByLabel('To', { exact: true }).fill(to);
  await page.getByRole('button', { name: 'View statement' }).click();
  const statement = section(page, 'Statement results');
  await expect(statement).toContainText('Closing balanceNGN 990.00');
  await fitsPhone(page);
  const approvedLine = statement
    .getByRole('row')
    .filter({ hasText: 'credit' })
    .filter({ hasText: 'NGN 1,000.00' });
  await approvedLine.getByRole('link').click();
  await expect(section(page, 'Journal entry details')).toContainText('collection.cash_confirmed');
  const journalUrl = page.url();
  await fitsPhone(page);

  await page.getByRole('link', { name: 'Chart of accounts' }).click();
  await page.getByRole('link', { name: 'Ledger reports' }).click();
  await page.getByLabel('As of').fill(to);
  await page.getByRole('button', { name: 'View report' }).click();
  await expect(
    section(page, 'Trial balance').getByRole('row').filter({ hasText: 'Customer savings' }),
  ).toContainText('NGN 990.00');
  await fitsPhone(page);

  await page.getByRole('combobox', { name: 'Report', exact: true }).selectOption('balance-sheet');
  await page.getByLabel('As of').fill(to);
  await page.getByRole('button', { name: 'View report' }).click();
  await expect(section(page, 'Balance sheet').getByRole('table', { name: 'Liabilities' })).toContainText(
    'NGN 990.00',
  );
  await fitsPhone(page);

  await page.getByRole('combobox', { name: 'Report', exact: true }).selectOption('profit-and-loss');
  await page.getByLabel('From', { exact: true }).fill(from);
  await page.getByLabel('To', { exact: true }).fill(to);
  await page.getByRole('button', { name: 'View report' }).click();
  await expect(section(page, 'Profit and loss')).toContainText('Net profitNGN 10.00');
  await fitsPhone(page);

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
  // Every link of the menu is in sight on the narrowest phone, with nothing to swipe to.
  await page.setViewportSize({ width: 320, height: 720 });
  const menu = page.getByRole('navigation', { name: 'Sections' });
  for (const link of await menu.getByRole('link').all()) await expect(link).toBeInViewport({ ratio: 1 });
  expect(await menu.evaluate((nav) => nav.scrollWidth <= nav.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.screenshot({ path: testInfo.outputPath('p13-dashboard-desktop.png'), fullPage: true });

  await page.goto(customerUrl);
  const goal = section(page, 'Target savings goal');
  await goal.getByRole('button', { name: 'Edit goal' }).click();
  await goal.getByLabel('Goal amount (NGN)').fill('500');
  await goal.getByRole('button', { name: 'Save goal' }).click();
  await expect(goal).toContainText('NGN 500.00');

  const movements = section(page, 'Withdrawals and moves');
  const move = async (action: string, amount: string) => {
    await movements.getByLabel('Action').selectOption(action);
    await movements.getByLabel('Movement amount (NGN)').fill(amount);
    await movements.getByRole('button', { name: 'Review movement' }).click();
  };
  const transfers: { key: string | undefined; body: unknown }[] = [];
  await page.route('**/target-transfers', async (route) => {
    const request = route.request();
    transfers.push({ key: request.headers()['idempotency-key'], body: request.postDataJSON() });
    if (transfers.length !== 1) return route.continue();
    const result = await route.fetch();
    expect(result.status()).toBe(201);
    await route.abort('failed');
  });
  await move('transfer', '400');
  await movements.getByRole('button', { name: 'Confirm transfer' }).click();
  await expect(movements.getByText('The outcome is unknown.', { exact: false })).toBeVisible();
  await expect(movements.getByRole('button', { name: 'Back' })).toHaveCount(0);
  await movements.getByRole('button', { name: 'Retry the same request' }).click();
  await expect(movements.getByRole('status')).toHaveText('Savings moved.');
  expect(transfers).toHaveLength(2);
  expect(transfers[0]).toMatchObject({ key: expect.any(String), body: { amountMinor: '40000' } });
  expect(transfers[1]).toEqual(transfers[0]);
  await expect(movements.getByRole('cell', { name: 'Moved to target savings' })).toHaveCount(1);
  await expect(section(page, 'Savings')).toContainText('Target savings balanceNGN 400.00');

  await move('target', '500');
  await movements.getByRole('button', { name: 'Confirm withdrawal record' }).click();
  await expect(movements.getByRole('alert')).toContainText('in that wallet');
  await expect(section(page, 'Savings')).toContainText('Target savings balanceNGN 400.00');
  await movements.getByRole('button', { name: 'Back' }).click();
  await move('target', '100');
  await movements.getByRole('button', { name: 'Confirm withdrawal record' }).click();
  await expect(movements.getByRole('cell', { name: 'Withdrawal from target savings' })).toBeVisible();
  await move('savings', '90');
  await movements.getByRole('button', { name: 'Confirm withdrawal record' }).click();
  await expect(movements.getByRole('cell', { name: 'Withdrawal from savings' })).toBeVisible();
  await expect(section(page, 'Savings')).toContainText('Savings balanceNGN 500.00');
  await expect(section(page, 'Savings')).toContainText('Target savings balanceNGN 300.00');

  // Asking to undo a withdrawal on the narrowest phone: nothing of the step is off the screen. Nothing is sent.
  await page.setViewportSize({ width: 320, height: 720 });
  const taken = movements.getByRole('row').filter({ hasText: 'Withdrawal from savings' });
  await taken.getByRole('button', { name: 'Undo', exact: true }).click();
  await taken.getByLabel('Why it must be undone').fill('Recorded twice by mistake');
  await taken.getByRole('button', { name: 'Review', exact: true }).click();
  await inSight(
    page,
    taken.getByText('This corrects the books. It moves no cash.'),
    taken.getByRole('button', { name: 'Ask to undo' }),
    taken.getByRole('button', { name: 'Back' }),
  );
  await taken.getByRole('button', { name: 'Back' }).click();
  await taken.getByRole('button', { name: 'Back' }).click();
  await page.setViewportSize({ width: 1280, height: 800 });

  await goal.getByRole('button', { name: 'Edit goal' }).click();
  await goal.getByLabel('Goal amount (NGN)').clear();
  await goal.getByRole('button', { name: 'Save goal' }).click();
  await expect(goal).toContainText('No goal set.');

  await page.getByRole('link', { name: 'Audit activity' }).click();
  const history = page.getByRole('table', { name: 'Audit history' });
  await expect(history.getByRole('rowheader', { name: 'Money moved (savings)', exact: true })).toHaveCount(3);
  const latest = history.getByRole('row').filter({ hasText: 'Money moved (savings)' }).first();
  await latest.getByText('Event details', { exact: true }).click();
  await expect(latest).toContainText('savings_withdrawal');
  const today = lagosDay();
  await page.getByLabel('From (WAT)').fill(today);
  await page.getByLabel('To (WAT)').fill(today);
  await page.getByRole('button', { name: 'Show activity' }).click();
  await expect(history.getByRole('rowheader', { name: 'Money moved (savings)', exact: true })).toHaveCount(3);

  // This business was never switched on for loans or investments: neither is offered in the menu, on a customer's
  // page or by address.
  await page.goto(customerUrl);
  await expect(section(page, 'Savings')).toBeVisible();
  for (const product of ['Loans', 'Investments']) {
    await expect(page.getByRole('link', { name: product, exact: true })).toHaveCount(0);
    await expect(section(page, product)).toHaveCount(0);
  }
  for (const product of ['loans', 'investments']) {
    await page.goto(`/${product}`);
    await expect(page.getByRole('alert').filter({ hasText: `not allowed to view ${product}` })).toBeVisible();
  }

  // Another business cannot open this customer or the journal entry.

  const stranger: Person = await newBusiness(request, 'stranger');
  const other = await browser.newContext();
  const theirs = await other.newPage();
  await signIn(theirs, stranger, stranger.business);
  await theirs.goto(customerUrl);
  await expect(heading(theirs, 'Customer not found')).toBeVisible();
  await expect(theirs.getByText(name)).toHaveCount(0);
  await theirs.goto(journalUrl);
  await expect(theirs.getByRole('alert').filter({ hasText: 'not found' })).toBeVisible();
  await expect(section(theirs, 'Journal entry details')).toHaveCount(0);
  await other.close();
});
